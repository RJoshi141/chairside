import { sql } from "kysely";
import { db } from "@/db/client";

// Liveness plus a DB round trip, so a broken DATABASE_URL shows up here first.
export async function GET() {
  try {
    await sql`select 1`.execute(db);
    return Response.json({ ok: true, db: "up" });
  } catch (err) {
    return Response.json({ ok: false, db: "down", error: String(err) }, { status: 503 });
  }
}
