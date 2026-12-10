-- migrate:up

create extension if not exists btree_gist; -- lets uuid equality share a GiST index with range overlap

create table shops (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  timezone       text not null,               -- IANA name; all times stored as timestamptz, converted at the edges
  buffer_minutes int  not null default 0 check (buffer_minutes >= 0),
  phone          text,
  address        text,
  created_at     timestamptz not null default now()
);

create table stylists (
  id         uuid primary key default gen_random_uuid(),
  shop_id    uuid not null references shops(id),
  name       text not null,
  specialty  text,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  unique (shop_id, name),
  unique (shop_id, id) -- target for composite FKs that pin rows to one shop
);

create table services (
  id               uuid primary key default gen_random_uuid(),
  shop_id          uuid not null references shops(id),
  slug             text not null,             -- stable handle the agent passes to tools
  name             text not null,
  duration_minutes int  check (duration_minutes > 0),
  price_cents      int  check (price_cents >= 0),
  requires_consult boolean not null default false,
  is_consult       boolean not null default false, -- the free consult itself, offered in place of requires_consult services
  created_at       timestamptz not null default now(),
  unique (shop_id, slug),
  unique (shop_id, id),
  -- consult-only services have no fixed duration or price; everything else must
  check (requires_consult or (duration_minutes is not null and price_cents is not null)),
  check (not (requires_consult and is_consult))
);

-- Which stylist performs which service. For requires_consult services this
-- records who does the consult, not who can be booked.
create table stylist_services (
  shop_id    uuid not null references shops(id),
  stylist_id uuid not null,
  service_id uuid not null,
  primary key (stylist_id, service_id),
  foreign key (shop_id, stylist_id) references stylists(shop_id, id),
  foreign key (shop_id, service_id) references services(shop_id, id)
);

-- migrate:down

drop table stylist_services;
drop table services;
drop table stylists;
drop table shops;
