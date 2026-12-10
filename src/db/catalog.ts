import type { Kysely } from "kysely";
import type { DB } from "./types";
import { fail, type Fail } from "./result";

export async function getShop(db: Kysely<DB>, shopId: string) {
  return db.selectFrom("shops").selectAll().where("id", "=", shopId).executeTakeFirstOrThrow();
}

export async function getServiceBySlug(db: Kysely<DB>, shopId: string, slug: string) {
  return db
    .selectFrom("services")
    .selectAll()
    .where("shop_id", "=", shopId)
    .where("slug", "=", slug)
    .executeTakeFirst();
}

export type Service = NonNullable<Awaited<ReturnType<typeof getServiceBySlug>>>;

/** Resolves a service the caller wants booked. Consult-only services are refused here, before any slot logic. */
export async function resolveBookableService(
  db: Kysely<DB>,
  shopId: string,
  slug: string,
): Promise<Service | Fail> {
  const service = await getServiceBySlug(db, shopId, slug);
  if (!service) return fail("unknown_service", `No service called "${slug}".`);
  if (service.requires_consult) {
    return fail(
      "requires_consult",
      `${service.name} can't be booked directly: it needs a free 15 minute consult first. Offer to book a consult (service "consult") or take a callback request.`,
    );
  }
  return service;
}

export async function findStylistByName(db: Kysely<DB>, shopId: string, name: string) {
  return db
    .selectFrom("stylists")
    .select(["id", "name"])
    .where("shop_id", "=", shopId)
    .where("active", "=", true)
    .where((eb) => eb(eb.fn("lower", ["name"]), "=", name.trim().toLowerCase()))
    .executeTakeFirst();
}

/** Stylist names who perform a service, for "Jordan doesn't do balayage, but Maya does" responses. */
export async function stylistsForService(db: Kysely<DB>, serviceId: string): Promise<string[]> {
  const rows = await db
    .selectFrom("stylist_services as ss")
    .innerJoin("stylists as s", "s.id", "ss.stylist_id")
    .select("s.name")
    .where("ss.service_id", "=", serviceId)
    .where("s.active", "=", true)
    .orderBy("s.name")
    .execute();
  return rows.map((r) => r.name);
}
