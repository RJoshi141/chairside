import type { Kysely } from "kysely";
import type { DB } from "./types";
import { getShop } from "./catalog";

// Everything the agent's prompt states as fact about the shop, read from the
// database so the prompt can't disagree with what the tools enforce.

export interface ShopProfile {
  name: string;
  timezone: string;
  phone: string | null;
  address: string | null;
  hours: { weekday: number; opens: string; closes: string }[]; // ISO weekday, shop-local HH:MM
  stylists: { name: string; specialty: string | null; weekdays: number[] }[];
  services: {
    slug: string;
    name: string;
    durationMinutes: number | null;
    priceCents: number | null;
    requiresConsult: boolean;
    isConsult: boolean;
    stylists: string[];
  }[];
}

const hhmm = (t: string) => t.slice(0, 5);

export async function loadShopProfile(db: Kysely<DB>, shopId: string): Promise<ShopProfile> {
  const [shop, hours, stylists, stylistDays, services, links] = await Promise.all([
    getShop(db, shopId),
    db.selectFrom("shop_hours").selectAll().where("shop_id", "=", shopId).orderBy("weekday").execute(),
    db.selectFrom("stylists").select(["id", "name", "specialty"]).where("shop_id", "=", shopId).where("active", "=", true).orderBy("name").execute(),
    db.selectFrom("stylist_hours").select(["stylist_id", "weekday"]).where("shop_id", "=", shopId).orderBy("weekday").execute(),
    db.selectFrom("services").selectAll().where("shop_id", "=", shopId).orderBy("requires_consult").orderBy("price_cents").execute(),
    db
      .selectFrom("stylist_services as ss")
      .innerJoin("stylists as s", "s.id", "ss.stylist_id")
      .select(["ss.service_id", "s.name"])
      .where("ss.shop_id", "=", shopId)
      .where("s.active", "=", true)
      .orderBy("s.name")
      .execute(),
  ]);

  return {
    name: shop.name,
    timezone: shop.timezone,
    phone: shop.phone,
    address: shop.address,
    hours: hours.map((h) => ({ weekday: h.weekday, opens: hhmm(h.opens_at), closes: hhmm(h.closes_at) })),
    stylists: stylists.map((s) => ({
      name: s.name,
      specialty: s.specialty,
      weekdays: stylistDays.filter((d) => d.stylist_id === s.id).map((d) => d.weekday),
    })),
    services: services.map((s) => ({
      slug: s.slug,
      name: s.name,
      durationMinutes: s.duration_minutes,
      priceCents: s.price_cents,
      requiresConsult: s.requires_consult,
      isConsult: s.is_consult,
      stylists: links.filter((l) => l.service_id === s.id).map((l) => l.name),
    })),
  };
}
