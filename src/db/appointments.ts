import type { Kysely } from "kysely";
import type { DB } from "./types";
import { fail, pgCode, type Result } from "./result";
import { getShop, resolveBookableService } from "./catalog";
import { candidateSlots, resolveStylist } from "./availability";
import { normalizeUsPhone } from "@/lib/phone";
import { formatSlotLabel, localDate } from "@/lib/time";

export interface AppointmentView {
  id: string;
  service: string;
  serviceSlug: string;
  stylist: string;
  clientName: string;
  startsAt: string;
  label: string;
}

const SLOT_GONE = "That time is no longer available. Check availability again and offer the caller new options.";

async function viewAppointments(db: Kysely<DB>, shopId: string, where: { id?: string; clientId?: string; from?: Date }) {
  const shop = await getShop(db, shopId);
  let q = db
    .selectFrom("appointments as a")
    .innerJoin("services as sv", "sv.id", "a.service_id")
    .innerJoin("stylists as st", "st.id", "a.stylist_id")
    .innerJoin("clients as c", "c.id", "a.client_id")
    .select([
      "a.id", "a.starts_at", "sv.name as service", "sv.slug as service_slug",
      "st.name as stylist", "c.name as client_name",
    ])
    .where("a.shop_id", "=", shopId)
    .where("a.status", "=", "booked")
    .orderBy("a.starts_at");
  if (where.id) q = q.where("a.id", "=", where.id);
  if (where.clientId) q = q.where("a.client_id", "=", where.clientId);
  if (where.from) q = q.where("a.starts_at", ">=", where.from);
  const rows = await q.execute();
  return rows.map(
    (r): AppointmentView => ({
      id: r.id,
      service: r.service,
      serviceSlug: r.service_slug,
      stylist: r.stylist,
      clientName: r.client_name,
      startsAt: r.starts_at.toISOString(),
      label: formatSlotLabel(r.starts_at, shop.timezone),
    }),
  );
}

// ---------------------------------------------------------------------------
// Book

export interface BookInput {
  shopId: string;
  serviceSlug: string;
  stylistName: string; // the stylist from the offered slot; "anyone" is resolved at availability time
  startsAt: string; // ISO, as returned by checkAvailability
  clientName: string;
  clientPhone: string;
  idempotencyKey?: string | null; // tool-call id; a retry returns the original booking
  callId?: string | null;
  now?: Date;
}

export type BookResult = Result<{ appointment: AppointmentView; alreadyBooked: boolean }>;

export async function book(db: Kysely<DB>, input: BookInput): Promise<BookResult> {
  if (input.idempotencyKey) {
    const prior = await byIdempotencyKey(db, input.shopId, input.idempotencyKey);
    if (prior === "cancelled") return fail("invalid_input", "This booking request was already made and has since been cancelled.");
    if (prior) return { ok: true, appointment: prior, alreadyBooked: true };
  }

  const phone = normalizeUsPhone(input.clientPhone);
  if (!phone) return fail("invalid_phone", "That doesn't look like a 10 digit US phone number. Ask the caller to repeat it.");
  const clientName = input.clientName.trim();
  if (!clientName) return fail("invalid_input", "Client name is required.");

  // Consult-only services stop here, before anything touches the slot logic.
  const service = await resolveBookableService(db, input.shopId, input.serviceSlug);
  if ("ok" in service) return service;

  const stylist = await resolveStylist(db, input.shopId, input.stylistName, service);
  if (stylist === null) return fail("invalid_input", "Book with the specific stylist from the offered slot.");
  if ("ok" in stylist) return stylist;

  const startsAt = new Date(input.startsAt);
  if (Number.isNaN(startsAt.getTime())) return fail("invalid_input", "startsAt must be an ISO timestamp from check_availability.");

  // Only accept a time candidate_slots would offer right now: on the grid, inside
  // hours, within the booking window, and free. The agent can't invent a time.
  const shop = await getShop(db, input.shopId);
  const day = localDate(startsAt, shop.timezone);
  const slot = (
    await candidateSlots(db, {
      shopId: input.shopId,
      serviceId: service.id,
      stylistId: stylist.id,
      fromDate: day,
      toDate: day,
      now: input.now ?? new Date(),
    })
  ).find((s) => s.startsAt.getTime() === startsAt.getTime());
  if (!slot) return fail("slot_unavailable", SLOT_GONE);

  // Keep the name on file if the number is known; callers aren't consistent about nicknames.
  await db
    .insertInto("clients")
    .values({ shop_id: input.shopId, name: clientName, phone })
    .onConflict((oc) => oc.columns(["shop_id", "phone"]).doNothing())
    .execute();
  const client = await db
    .selectFrom("clients")
    .select("id")
    .where("shop_id", "=", input.shopId)
    .where("phone", "=", phone)
    .executeTakeFirstOrThrow();

  try {
    const { id } = await db
      .insertInto("appointments")
      .values({
        shop_id: input.shopId,
        stylist_id: stylist.id,
        service_id: service.id,
        client_id: client.id,
        starts_at: slot.startsAt,
        ends_at: slot.endsAt,
        blocked_until: slot.blockedUntil,
        idempotency_key: input.idempotencyKey ?? null,
        call_id: input.callId ?? null,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const [appointment] = await viewAppointments(db, input.shopId, { id });
    return { ok: true, appointment, alreadyBooked: false };
  } catch (err) {
    // Lost a race for the slot: the exclusion constraint is the real arbiter.
    if (pgCode(err) === "23P01") return fail("slot_unavailable", SLOT_GONE);
    // Concurrent retry with the same key got there first.
    if (pgCode(err) === "23505" && input.idempotencyKey) {
      const prior = await byIdempotencyKey(db, input.shopId, input.idempotencyKey);
      if (prior && prior !== "cancelled") return { ok: true, appointment: prior, alreadyBooked: true };
    }
    throw err;
  }
}

// A retry of a booking that was since cancelled must not resurrect it, so that case is reported separately.
async function byIdempotencyKey(
  db: Kysely<DB>,
  shopId: string,
  key: string,
): Promise<AppointmentView | "cancelled" | undefined> {
  const row = await db
    .selectFrom("appointments")
    .select(["id", "status"])
    .where("shop_id", "=", shopId)
    .where("idempotency_key", "=", key)
    .executeTakeFirst();
  if (!row) return undefined;
  if (row.status === "cancelled") return "cancelled";
  const [view] = await viewAppointments(db, shopId, { id: row.id });
  return view;
}

// ---------------------------------------------------------------------------
// Look up (no caller ID in v1, so the phone number the caller gives is the key)

export type FindResult = Result<{ clientName: string; appointments: AppointmentView[] }>;

export async function findUpcomingAppointments(
  db: Kysely<DB>,
  input: { shopId: string; phone: string; now?: Date },
): Promise<FindResult> {
  const phone = normalizeUsPhone(input.phone);
  if (!phone) return fail("invalid_phone", "That doesn't look like a 10 digit US phone number. Ask the caller to repeat it.");
  const client = await db
    .selectFrom("clients")
    .select(["id", "name"])
    .where("shop_id", "=", input.shopId)
    .where("phone", "=", phone)
    .executeTakeFirst();
  if (!client) return fail("not_found", "No client with that phone number.");
  const appointments = await viewAppointments(db, input.shopId, { clientId: client.id, from: input.now ?? new Date() });
  return { ok: true, clientName: client.name, appointments };
}

/** Loads a booked, upcoming appointment, but only if it belongs to the caller's phone number. */
async function ownedAppointment(db: Kysely<DB>, shopId: string, appointmentId: string, phone: string) {
  return db
    .selectFrom("appointments as a")
    .innerJoin("clients as c", "c.id", "a.client_id")
    .select(["a.id", "a.status", "a.service_id", "a.stylist_id", "a.starts_at"])
    .where("a.shop_id", "=", shopId)
    .where("a.id", "=", appointmentId)
    .where("c.phone", "=", phone)
    .executeTakeFirst();
}

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

// ---------------------------------------------------------------------------
// Reschedule: same service, new time and optionally a different stylist. Updated
// in place so the appointment keeps its id and history.

export interface RescheduleInput {
  shopId: string;
  appointmentId: string;
  clientPhone: string;
  startsAt: string;
  stylistName?: string | null; // omit to keep the current stylist
  now?: Date;
}

export type RescheduleResult = Result<{ appointment: AppointmentView }>;

export async function reschedule(db: Kysely<DB>, input: RescheduleInput): Promise<RescheduleResult> {
  const phone = normalizeUsPhone(input.clientPhone);
  if (!phone) return fail("invalid_phone", "That doesn't look like a 10 digit US phone number.");
  if (!isUuid(input.appointmentId)) return fail("not_found", "No upcoming appointment with that id for this caller.");
  const now = input.now ?? new Date();

  const appt = await ownedAppointment(db, input.shopId, input.appointmentId, phone);
  if (!appt || appt.status !== "booked" || appt.starts_at < now) {
    return fail("not_found", "No upcoming appointment with that id for this caller.");
  }

  const service = await db.selectFrom("services").selectAll().where("id", "=", appt.service_id).executeTakeFirstOrThrow();
  let stylistId = appt.stylist_id;
  if (input.stylistName) {
    const stylist = await resolveStylist(db, input.shopId, input.stylistName, service);
    if (stylist && "ok" in stylist) return stylist;
    if (stylist) stylistId = stylist.id;
  }

  const startsAt = new Date(input.startsAt);
  if (Number.isNaN(startsAt.getTime())) return fail("invalid_input", "startsAt must be an ISO timestamp from check_availability.");

  const shop = await getShop(db, input.shopId);
  const day = localDate(startsAt, shop.timezone);
  const slot = (
    await candidateSlots(db, {
      shopId: input.shopId,
      serviceId: service.id,
      stylistId,
      fromDate: day,
      toDate: day,
      now,
      ignoreAppointmentId: appt.id, // moving 10:00 to 10:15 shouldn't collide with itself
    })
  ).find((s) => s.startsAt.getTime() === startsAt.getTime());
  if (!slot) return fail("slot_unavailable", SLOT_GONE);

  try {
    await db
      .updateTable("appointments")
      .set({ stylist_id: stylistId, starts_at: slot.startsAt, ends_at: slot.endsAt, blocked_until: slot.blockedUntil })
      .where("id", "=", appt.id)
      .where("status", "=", "booked")
      .execute();
  } catch (err) {
    if (pgCode(err) === "23P01") return fail("slot_unavailable", SLOT_GONE);
    throw err;
  }
  const [appointment] = await viewAppointments(db, input.shopId, { id: appt.id });
  return { ok: true, appointment };
}

// ---------------------------------------------------------------------------
// Cancel. Idempotent: cancelling twice reports success both times.

export type CancelResult = Result<{ appointmentId: string; alreadyCancelled: boolean }>;

export async function cancel(
  db: Kysely<DB>,
  input: { shopId: string; appointmentId: string; clientPhone: string; now?: Date },
): Promise<CancelResult> {
  const phone = normalizeUsPhone(input.clientPhone);
  if (!phone) return fail("invalid_phone", "That doesn't look like a 10 digit US phone number.");
  if (!isUuid(input.appointmentId)) return fail("not_found", "No appointment with that id for this caller.");

  const appt = await ownedAppointment(db, input.shopId, input.appointmentId, phone);
  if (!appt) return fail("not_found", "No appointment with that id for this caller.");
  if (appt.status === "cancelled") return { ok: true, appointmentId: appt.id, alreadyCancelled: true };
  if (appt.starts_at < (input.now ?? new Date())) return fail("not_found", "That appointment has already happened.");

  await db
    .updateTable("appointments")
    .set({ status: "cancelled", cancelled_at: new Date() })
    .where("id", "=", appt.id)
    .where("status", "=", "booked")
    .execute();
  return { ok: true, appointmentId: appt.id, alreadyCancelled: false };
}
