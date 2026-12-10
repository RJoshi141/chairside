-- migrate:up

create table clients (
  id         uuid primary key default gen_random_uuid(),
  shop_id    uuid not null references shops(id),
  name       text not null,
  phone      text not null,  -- normalized to E.164 in src/lib before insert
  created_at timestamptz not null default now(),
  unique (shop_id, phone),   -- lookup key for reschedule/cancel (no caller ID in v1)
  unique (shop_id, id)
);

create table appointments (
  id              uuid primary key default gen_random_uuid(),
  shop_id         uuid not null references shops(id),
  stylist_id      uuid not null,
  service_id      uuid not null,
  client_id       uuid not null,
  starts_at       timestamptz not null,
  ends_at         timestamptz not null,
  -- ends_at + shop buffer, computed in the app. Stored rather than derived
  -- because timestamptz + interval isn't immutable, so it can't feed a generated column.
  blocked_until   timestamptz not null,
  time_range      tstzrange generated always as (tstzrange(starts_at, blocked_until, '[)')) stored,
  status          text not null default 'booked' check (status in ('booked', 'cancelled')),
  call_id         uuid,      -- FK added with the calls table
  idempotency_key text,      -- tool-call id, so a retried booking returns the original row
  created_at      timestamptz not null default now(),
  cancelled_at    timestamptz,
  check (ends_at > starts_at),
  check (blocked_until >= ends_at),
  check ((status = 'cancelled') = (cancelled_at is not null)),
  unique (shop_id, idempotency_key),
  foreign key (shop_id, client_id) references clients(shop_id, id),
  -- the stylist must actually offer the service
  foreign key (stylist_id, service_id) references stylist_services(stylist_id, service_id),
  -- Double-booking is impossible at the DB level. Cancelled rows free the slot.
  -- The range includes the buffer, so back-to-back bookings closer than the buffer also collide.
  constraint appointments_no_overlap
    exclude using gist (stylist_id with =, time_range with &&) where (status = 'booked')
);

create index appointments_shop_starts_idx on appointments (shop_id, starts_at);
create index appointments_client_idx on appointments (client_id, starts_at);

-- Second line of defense behind the booking endpoints: consult-only services
-- can't become appointments no matter which code path writes the row.
create function reject_consult_only_services() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from services where id = new.service_id and requires_consult) then
    raise exception 'service % requires a consult and cannot be booked', new.service_id
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger appointments_reject_consult_only
  before insert or update of service_id on appointments
  for each row execute function reject_consult_only_services();

-- migrate:down

drop table appointments;
drop function reject_consult_only_services();
drop table clients;
