import { sql } from "kysely";
import { db } from "@/db/client";

export const SHOP = "f3a0f3a0-0000-4000-8000-000000000001";

/** Clears everything a test can create, keeping the seeded catalog. */
export async function resetActivity() {
  await sql`truncate appointments, callbacks, webhook_events, calls, clients cascade`.execute(db);
}

/** A shop-local wall-clock time as a Date. Pacific is UTC-8 throughout December. */
export const pt = (date: string, time: string) => new Date(`${date}T${time}:00-08:00`);
