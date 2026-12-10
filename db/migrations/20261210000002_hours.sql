-- migrate:up

-- Wall-clock hours in the shop's timezone. Weekday is ISO (1 = Monday ... 7 = Sunday)
-- to match extract(isodow ...). No row for a day means closed / not working.

create table shop_hours (
  shop_id    uuid not null references shops(id),
  weekday    smallint not null check (weekday between 1 and 7),
  opens_at   time not null,
  closes_at  time not null,
  primary key (shop_id, weekday),
  check (closes_at > opens_at)
);

-- Availability is the intersection of shop hours and stylist hours.
create table stylist_hours (
  shop_id    uuid not null references shops(id),
  stylist_id uuid not null,
  weekday    smallint not null check (weekday between 1 and 7),
  starts_at  time not null,
  ends_at    time not null,
  primary key (stylist_id, weekday),
  foreign key (shop_id, stylist_id) references stylists(shop_id, id),
  check (ends_at > starts_at)
);

-- migrate:down

drop table stylist_hours;
drop table shop_hours;
