// Checks the guarantees that live in the database itself, not in app code.
// Runs against the test DB that test/global-setup.ts rebuilds. Every test runs in a transaction
// that is rolled back, so the seed is never modified.
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "./client";
import { resetActivity, SHOP } from "../../test/helpers";

const pg = new Client({ connectionString: process.env.DATABASE_URL });

const ids: Record<string, string> = {};
let clientId: string;

beforeAll(async () => {
  await resetActivity(); // other test files leave rows behind in the shared test DB
  await db.destroy();
  await pg.connect();
  const { rows: st } = await pg.query("select id, name from stylists where shop_id = $1", [SHOP]);
  for (const r of st) ids[r.name] = r.id;
  const { rows: sv } = await pg.query("select id, slug from services where shop_id = $1", [SHOP]);
  for (const r of sv) ids[r.slug] = r.id;
});
afterAll(() => pg.end());

beforeEach(async () => {
  await pg.query("begin");
  const { rows } = await pg.query(
    "insert into clients (shop_id, name, phone) values ($1, 'Test Client', '+15035550100') returning id",
    [SHOP],
  );
  clientId = rows[0].id;
});
afterEach(() => pg.query("rollback"));

// Inserts one appointment. Times are Pacific wall clock on a Wednesday.
function book(stylist: string, service: string, start: string, end: string, blockedUntil: string, extra = "") {
  return pg.query(
    `insert into appointments (shop_id, stylist_id, service_id, client_id, starts_at, ends_at, blocked_until ${extra ? ", idempotency_key" : ""})
     values ($1, $2, $3, $4, $5, $6, $7 ${extra ? ", $8" : ""}) returning id`,
    [SHOP, ids[stylist], ids[service], clientId,
      `2026-12-16 ${start} America/Los_Angeles`, `2026-12-16 ${end} America/Los_Angeles`,
      `2026-12-16 ${blockedUntil} America/Los_Angeles`, ...(extra ? [extra] : [])],
  );
}

// A failed statement aborts the transaction, so wrap expected failures in a savepoint.
async function expectPgError(p: () => Promise<unknown>, code: string) {
  await pg.query("savepoint s");
  await expect(p()).rejects.toMatchObject({ code });
  await pg.query("rollback to savepoint s");
}

describe("appointments exclusion constraint", () => {
  it("rejects an overlapping booking for the same stylist", async () => {
    await book("Jordan", "mens-cut", "10:00", "10:30", "10:40");
    await expectPgError(() => book("Jordan", "fade", "10:15", "11:00", "11:10"), "23P01");
  });

  it("enforces the buffer: a start inside it collides, a start at its end does not", async () => {
    await book("Jordan", "mens-cut", "10:00", "10:30", "10:40");
    await expectPgError(() => book("Jordan", "mens-cut", "10:35", "11:05", "11:15"), "23P01");
    await expect(book("Jordan", "mens-cut", "10:40", "11:10", "11:20")).resolves.toBeTruthy();
  });

  it("allows different stylists at the same time", async () => {
    await book("Jordan", "womens-cut", "10:00", "11:00", "11:10");
    await expect(book("Maya", "womens-cut", "10:00", "11:00", "11:10")).resolves.toBeTruthy();
  });

  it("frees the slot when an appointment is cancelled", async () => {
    const { rows } = await book("Jordan", "mens-cut", "10:00", "10:30", "10:40");
    await pg.query("update appointments set status = 'cancelled', cancelled_at = now() where id = $1", [rows[0].id]);
    await expect(book("Jordan", "mens-cut", "10:00", "10:30", "10:40")).resolves.toBeTruthy();
  });
});

describe("booking rules", () => {
  it("rejects consult-only services even when the stylist is linked to them", async () => {
    await expectPgError(() => book("Maya", "color-correction", "10:00", "13:00", "13:10"), "23514");
    await expectPgError(() => book("Priya", "extensions", "10:00", "13:00", "13:10"), "23514");
  });

  it("rejects switching an existing appointment to a consult-only service", async () => {
    const { rows } = await book("Maya", "womens-cut", "10:00", "11:00", "11:10");
    await expectPgError(
      () => pg.query("update appointments set service_id = $1 where id = $2", [ids["color-correction"], rows[0].id]),
      "23514",
    );
  });

  it("allows booking the free consult", async () => {
    await expect(book("Maya", "consult", "10:00", "10:15", "10:25")).resolves.toBeTruthy();
  });

  it("rejects a service the stylist doesn't offer", async () => {
    await expectPgError(() => book("Jordan", "balayage", "10:00", "13:00", "13:10"), "23503");
  });

  it("rejects a reused idempotency key", async () => {
    await book("Jordan", "mens-cut", "10:00", "10:30", "10:40", "toolcall_123");
    await expectPgError(() => book("Maya", "womens-cut", "12:00", "13:00", "13:10", "toolcall_123"), "23505");
  });
});

describe("webhook idempotency", () => {
  it("rejects a duplicate dedupe key", async () => {
    const insert = () =>
      pg.query(
        `insert into webhook_events (shop_id, provider, dedupe_key, event_type, payload)
         values ($1, 'vapi', 'call_abc:end-of-call-report', 'end-of-call-report', '{}')`,
        [SHOP],
      );
    await insert();
    await expectPgError(insert, "23505");
  });
});
