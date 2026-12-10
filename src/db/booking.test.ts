// Availability, booking, reschedule and cancel against the real test database.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "./client";
import { checkAvailability } from "./availability";
import { book, cancel, findUpcomingAppointments, reschedule, type BookInput } from "./appointments";
import { pt, resetActivity, SHOP } from "../../test/helpers";

// Monday morning. Wednesday 12/16 is comfortably inside the booking window.
const NOW = pt("2026-12-14", "08:00");
const WED = "2026-12-16";

const localTimes = (slots: { startsAt: string }[]) =>
  slots.map((s) =>
    new Date(s.startsAt).toLocaleTimeString("en-GB", { timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit" }),
  );

const bookInput = (over: Partial<BookInput> = {}): BookInput => ({
  shopId: SHOP,
  serviceSlug: "womens-cut",
  stylistName: "Maya",
  startsAt: pt(WED, "10:00").toISOString(),
  clientName: "Sam Rivera",
  clientPhone: "(503) 555-0100",
  now: NOW,
  ...over,
});

const appointmentCount = async () =>
  Number((await db.selectFrom("appointments").select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n);

beforeEach(resetActivity);
afterAll(() => db.destroy());

describe("checkAvailability", () => {
  it("offers three spread-out openings for anyone", async () => {
    const r = await checkAvailability(db, { shopId: SHOP, serviceSlug: "womens-cut", dateFrom: WED, now: NOW });
    if (!r.ok) throw new Error(r.message);
    expect(localTimes(r.slots)).toEqual(["10:00", "12:45", "15:30"]);
    expect(r.totalOpenings).toBe(33); // 10:00..18:00 every 15 min, one per start time
    expect(r.slots[0].label).toBe("Wednesday, December 16 at 10:00 AM");
  });

  it("has nothing for a fade on Saturday (Jordan is off)", async () => {
    const r = await checkAvailability(db, { shopId: SHOP, serviceSlug: "fade", dateFrom: "2026-12-19", now: NOW });
    expect(r.ok && r.slots).toEqual([]);
  });

  it("starts Priya at noon on Tuesdays", async () => {
    const r = await checkAvailability(db, {
      shopId: SHOP, serviceSlug: "curly-cut", stylistName: "Priya", dateFrom: "2026-12-15", now: NOW,
    });
    expect(r.ok && localTimes(r.slots)[0]).toBe("12:00");
  });

  it("ends service by closing: last 75 minute curly cut starts at 5:45pm", async () => {
    const r = await checkAvailability(db, {
      shopId: SHOP, serviceSlug: "curly-cut", dateFrom: WED, timeFrom: "17:00", now: NOW,
    });
    // 17:00, 17:15, 17:30, 17:45; 18:00 would end at 7:15pm
    expect(r.ok && r.totalOpenings).toBe(4);
  });

  it("filters start times to the requested window", async () => {
    const r = await checkAvailability(db, {
      shopId: SHOP, serviceSlug: "mens-cut", dateFrom: WED, timeFrom: "13:00", timeTo: "15:00", now: NOW,
    });
    if (!r.ok) throw new Error(r.message);
    for (const t of localTimes(r.slots)) expect(t >= "13:00" && t < "15:00").toBe(true);
  });

  it("refuses consult-only services and points to the consult", async () => {
    const r = await checkAvailability(db, { shopId: SHOP, serviceSlug: "color-correction", dateFrom: WED, now: NOW });
    expect(r).toMatchObject({ ok: false, error: "requires_consult" });
    expect(!r.ok && r.message).toContain("consult");
  });

  it("says who does a service when the named stylist doesn't", async () => {
    const r = await checkAvailability(db, {
      shopId: SHOP, serviceSlug: "balayage", stylistName: "Jordan", dateFrom: WED, now: NOW,
    });
    expect(r).toMatchObject({ ok: false, error: "stylist_does_not_offer_service" });
    expect(!r.ok && r.message).toContain("Maya");
  });

  it("respects the 1 hour lead time, rounded up to the grid", async () => {
    const r = await checkAvailability(db, {
      shopId: SHOP, serviceSlug: "mens-cut", stylistName: "Jordan", dateFrom: WED, now: pt(WED, "10:20"),
    });
    expect(r.ok && localTimes(r.slots)[0]).toBe("11:30");
  });

  it("has nothing past the 60 day horizon", async () => {
    const r = await checkAvailability(db, { shopId: SHOP, serviceSlug: "mens-cut", dateFrom: "2027-02-17", now: NOW });
    expect(r.ok && r.slots).toEqual([]);
  });

  it("hides a booked slot and its buffer", async () => {
    await book(db, bookInput()); // Maya 10:00-11:00, blocked to 11:10
    const r = await checkAvailability(db, {
      shopId: SHOP, serviceSlug: "womens-cut", stylistName: "Maya", dateFrom: WED, timeTo: "12:00", now: NOW,
    });
    expect(r.ok && localTimes(r.slots)[0]).toBe("11:15");
  });

  it("gives an 'anyone' opening to the least-booked stylist", async () => {
    await book(db, bookInput({ stylistName: "Jordan", startsAt: pt(WED, "16:00").toISOString() }));
    await book(db, bookInput({ stylistName: "Priya", startsAt: pt(WED, "16:00").toISOString(), clientPhone: "5035550101" }));
    const r = await checkAvailability(db, {
      shopId: SHOP, serviceSlug: "womens-cut", dateFrom: WED, timeTo: "10:15", now: NOW,
    });
    expect(r.ok && r.slots.map((s) => s.stylist)).toEqual(["Maya"]);
  });

  it("rejects malformed and oversized ranges", async () => {
    const bad = await checkAvailability(db, { shopId: SHOP, serviceSlug: "fade", dateFrom: "next tuesday", now: NOW });
    expect(bad).toMatchObject({ ok: false, error: "invalid_input" });
    const wide = await checkAvailability(db, {
      shopId: SHOP, serviceSlug: "fade", dateFrom: WED, dateTo: "2027-01-30", now: NOW,
    });
    expect(wide).toMatchObject({ ok: false, error: "invalid_input" });
  });
});

describe("book", () => {
  it("books an offered slot and normalizes the phone", async () => {
    const r = await book(db, bookInput());
    if (!r.ok) throw new Error(r.message);
    expect(r.appointment).toMatchObject({ stylist: "Maya", service: "Women's cut", clientName: "Sam Rivera" });
    expect(r.appointment.label).toBe("Wednesday, December 16 at 10:00 AM");
    const client = await db.selectFrom("clients").select("phone").executeTakeFirstOrThrow();
    expect(client.phone).toBe("+15035550100");
  });

  it("never books a consult-only service, whatever the input", async () => {
    for (const serviceSlug of ["color-correction", "extensions"]) {
      const r = await book(db, bookInput({ serviceSlug, stylistName: serviceSlug === "extensions" ? "Priya" : "Maya" }));
      expect(r).toMatchObject({ ok: false, error: "requires_consult" });
    }
    expect(await appointmentCount()).toBe(0);
  });

  it("books the free consult", async () => {
    const r = await book(db, bookInput({ serviceSlug: "consult" }));
    expect(r.ok).toBe(true);
  });

  it.each([
    ["off the grid", "10:07"],
    ["after closing", "18:30"], // 60 min cut would end at 7:30pm
    ["before opening", "09:00"],
  ])("rejects a time %s", async (_, time) => {
    const r = await book(db, bookInput({ startsAt: pt(WED, time).toISOString() }));
    expect(r).toMatchObject({ ok: false, error: "slot_unavailable" });
  });

  it("rejects a day the stylist doesn't work", async () => {
    const r = await book(db, bookInput({ serviceSlug: "fade", stylistName: "Jordan", startsAt: pt("2026-12-19", "10:00").toISOString() }));
    expect(r).toMatchObject({ ok: false, error: "slot_unavailable" });
  });

  it("rejects a slot inside the lead time", async () => {
    const r = await book(db, bookInput({ now: pt(WED, "09:30") }));
    expect(r).toMatchObject({ ok: false, error: "slot_unavailable" });
  });

  it("rejects an already-taken slot", async () => {
    await book(db, bookInput());
    const r = await book(db, bookInput({ clientPhone: "5035550199", startsAt: pt(WED, "10:30").toISOString() }));
    expect(r).toMatchObject({ ok: false, error: "slot_unavailable" });
  });

  it("lets exactly one of two simultaneous bookings win", async () => {
    const results = await Promise.all([
      book(db, bookInput({ clientPhone: "5035550101" })),
      book(db, bookInput({ clientPhone: "5035550102" })),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({ error: "slot_unavailable" });
  });

  it("returns the original booking when a tool call is retried", async () => {
    const first = await book(db, bookInput({ idempotencyKey: "tc_1" }));
    const retry = await book(db, bookInput({ idempotencyKey: "tc_1" }));
    expect(retry).toMatchObject({ ok: true, alreadyBooked: true });
    expect(first.ok && retry.ok && retry.appointment.id).toBe(first.ok && first.appointment.id);
    expect(await appointmentCount()).toBe(1);
  });

  it("doesn't resurrect a cancelled booking on retry", async () => {
    const first = await book(db, bookInput({ idempotencyKey: "tc_2" }));
    if (!first.ok) throw new Error(first.message);
    await cancel(db, { shopId: SHOP, appointmentId: first.appointment.id, clientPhone: "5035550100", now: NOW });
    const retry = await book(db, bookInput({ idempotencyKey: "tc_2" }));
    expect(retry.ok).toBe(false);
  });

  it("keeps the name already on file for a known number", async () => {
    await book(db, bookInput());
    await book(db, bookInput({ clientName: "Sammy", startsAt: pt(WED, "14:00").toISOString() }));
    const clients = await db.selectFrom("clients").select("name").execute();
    expect(clients).toEqual([{ name: "Sam Rivera" }]);
  });

  it("asks again for a bad phone number", async () => {
    const r = await book(db, bookInput({ clientPhone: "555-0100" }));
    expect(r).toMatchObject({ ok: false, error: "invalid_phone" });
  });
});

describe("lookup, reschedule, cancel", () => {
  async function seeded() {
    const r = await book(db, bookInput());
    if (!r.ok) throw new Error(r.message);
    return r.appointment;
  }

  it("finds upcoming appointments by phone in any format", async () => {
    const appt = await seeded();
    const r = await findUpcomingAppointments(db, { shopId: SHOP, phone: "503.555.0100", now: NOW });
    expect(r).toMatchObject({ ok: true, clientName: "Sam Rivera" });
    expect(r.ok && r.appointments.map((a) => a.id)).toEqual([appt.id]);
  });

  it("moves an appointment into time overlapping its own old slot", async () => {
    const appt = await seeded();
    const r = await reschedule(db, {
      shopId: SHOP, appointmentId: appt.id, clientPhone: "5035550100", startsAt: pt(WED, "10:15").toISOString(), now: NOW,
    });
    expect(r.ok && r.appointment.label).toBe("Wednesday, December 16 at 10:15 AM");
    expect(await appointmentCount()).toBe(1);
  });

  it("moves to a different stylist who offers the service", async () => {
    const appt = await seeded();
    const r = await reschedule(db, {
      shopId: SHOP, appointmentId: appt.id, clientPhone: "5035550100", stylistName: "Jordan",
      startsAt: pt(WED, "15:00").toISOString(), now: NOW,
    });
    expect(r.ok && r.appointment.stylist).toBe("Jordan");
  });

  it("won't move into someone else's booking", async () => {
    const appt = await seeded();
    await book(db, bookInput({ clientPhone: "5035550199", startsAt: pt(WED, "14:00").toISOString() }));
    const r = await reschedule(db, {
      shopId: SHOP, appointmentId: appt.id, clientPhone: "5035550100", startsAt: pt(WED, "14:30").toISOString(), now: NOW,
    });
    expect(r).toMatchObject({ ok: false, error: "slot_unavailable" });
  });

  it("only touches appointments that belong to the caller's number", async () => {
    const appt = await seeded();
    const args = { shopId: SHOP, appointmentId: appt.id, clientPhone: "5035550199", now: NOW };
    expect(await reschedule(db, { ...args, startsAt: pt(WED, "15:00").toISOString() })).toMatchObject({ error: "not_found" });
    expect(await cancel(db, args)).toMatchObject({ error: "not_found" });
    expect(await cancel(db, { ...args, appointmentId: "not-a-uuid" })).toMatchObject({ error: "not_found" });
  });

  it("cancels idempotently and frees the slot", async () => {
    const appt = await seeded();
    const args = { shopId: SHOP, appointmentId: appt.id, clientPhone: "5035550100", now: NOW };
    expect(await cancel(db, args)).toMatchObject({ ok: true, alreadyCancelled: false });
    expect(await cancel(db, args)).toMatchObject({ ok: true, alreadyCancelled: true });
    const rebook = await book(db, bookInput({ clientPhone: "5035550199" }));
    expect(rebook.ok).toBe(true);
  });
});
