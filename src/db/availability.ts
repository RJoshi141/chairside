import { sql, type Kysely } from "kysely";
import type { DB } from "./types";
import { fail, type Result } from "./result";
import { findStylistByName, getShop, resolveBookableService, stylistsForService, type Service } from "./catalog";
import { bookingWindow, MAX_SEARCH_DAYS, SLOT_OPTIONS } from "@/lib/policy";
import { onePerStartTime, pickSpread } from "@/lib/slots";
import { daysBetween, formatSlotLabel, isLocalDate, isLocalTime } from "@/lib/time";

export interface SlotRow {
  stylistId: string;
  startsAt: Date;
  endsAt: Date;
  blockedUntil: Date;
  dayLoad: number;
}

/** Thin wrapper over the candidate_slots() SQL function. */
export async function candidateSlots(
  db: Kysely<DB>,
  args: {
    shopId: string;
    serviceId: string;
    stylistId: string | null;
    fromDate: string;
    toDate: string;
    timeFrom?: string | null;
    timeTo?: string | null;
    now: Date;
    ignoreAppointmentId?: string | null;
  },
): Promise<SlotRow[]> {
  const { earliest, latest } = bookingWindow(args.now);
  const { rows } = await sql<{
    stylist_id: string;
    starts_at: Date;
    ends_at: Date;
    blocked_until: Date;
    day_load: number;
  }>`
    select * from candidate_slots(
      ${args.shopId}::uuid, ${args.serviceId}::uuid, ${args.stylistId}::uuid,
      ${args.fromDate}::date, ${args.toDate}::date,
      ${args.timeFrom ?? null}::time, ${args.timeTo ?? null}::time,
      ${earliest}::timestamptz, ${latest}::timestamptz,
      ${args.ignoreAppointmentId ?? null}::uuid
    )`.execute(db);
  return rows.map((r) => ({
    stylistId: r.stylist_id,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    blockedUntil: r.blocked_until,
    dayLoad: r.day_load,
  }));
}

export interface CheckAvailabilityInput {
  shopId: string;
  serviceSlug: string;
  stylistName?: string | null; // null / "anyone" = any stylist who offers it
  dateFrom: string; // shop-local YYYY-MM-DD
  dateTo?: string | null; // defaults to dateFrom
  timeFrom?: string | null; // shop-local HH:MM, filters start times
  timeTo?: string | null;
  now?: Date;
}

export interface OfferedSlot {
  stylist: string;
  startsAt: string; // ISO; the agent passes this back to book unchanged
  label: string; // spoken form, shop-local
}

export type CheckAvailabilityResult = Result<{
  service: { slug: string; name: string; durationMinutes: number; priceCents: number };
  slots: OfferedSlot[];
  totalOpenings: number;
}>;

export async function checkAvailability(db: Kysely<DB>, input: CheckAvailabilityInput): Promise<CheckAvailabilityResult> {
  const dateTo = input.dateTo ?? input.dateFrom;
  if (!isLocalDate(input.dateFrom) || !isLocalDate(dateTo)) return fail("invalid_input", "Dates must be YYYY-MM-DD.");
  const span = daysBetween(input.dateFrom, dateTo);
  if (span < 0) return fail("invalid_input", "dateTo is before dateFrom.");
  if (span >= MAX_SEARCH_DAYS) return fail("invalid_input", `Search at most ${MAX_SEARCH_DAYS} days at a time.`);
  for (const t of [input.timeFrom, input.timeTo]) {
    if (t != null && !isLocalTime(t)) return fail("invalid_input", "Times must be HH:MM, 24-hour.");
  }

  const service = await resolveBookableService(db, input.shopId, input.serviceSlug);
  if ("ok" in service) return service;

  const stylist = await resolveStylist(db, input.shopId, input.stylistName, service);
  if (stylist && "ok" in stylist) return stylist;

  const shop = await getShop(db, input.shopId);
  const rows = await candidateSlots(db, {
    shopId: input.shopId,
    serviceId: service.id,
    stylistId: stylist?.id ?? null,
    fromDate: input.dateFrom,
    toDate: dateTo,
    timeFrom: input.timeFrom,
    timeTo: input.timeTo,
    now: input.now ?? new Date(),
  });

  const openings = stylist ? rows : onePerStartTime(rows);
  const names = await stylistNames(db, input.shopId);
  return {
    ok: true,
    service: {
      slug: service.slug,
      name: service.name,
      durationMinutes: service.duration_minutes!,
      priceCents: service.price_cents!,
    },
    slots: pickSpread(openings, SLOT_OPTIONS).map((r) => ({
      stylist: names.get(r.stylistId)!,
      startsAt: r.startsAt.toISOString(),
      label: formatSlotLabel(r.startsAt, shop.timezone),
    })),
    totalOpenings: openings.length,
  };
}

/** null means "anyone". Returns a Fail if the named stylist is unknown or doesn't do this service. */
export async function resolveStylist(db: Kysely<DB>, shopId: string, name: string | null | undefined, service: Service) {
  if (!name || /^(any|anyone|no preference)$/i.test(name.trim())) return null;
  const stylist = await findStylistByName(db, shopId, name);
  if (!stylist) return fail("unknown_stylist", `No stylist named "${name}".`);
  const offeredBy = await stylistsForService(db, service.id);
  if (!offeredBy.includes(stylist.name)) {
    return fail(
      "stylist_does_not_offer_service",
      `${stylist.name} doesn't do ${service.name}. It's offered by: ${offeredBy.join(", ")}.`,
    );
  }
  return stylist;
}

async function stylistNames(db: Kysely<DB>, shopId: string): Promise<Map<string, string>> {
  const rows = await db.selectFrom("stylists").select(["id", "name"]).where("shop_id", "=", shopId).execute();
  return new Map(rows.map((r) => [r.id, r.name]));
}
