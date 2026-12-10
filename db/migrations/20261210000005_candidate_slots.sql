-- migrate:up

-- Every bookable start time for a service, on a 15 minute grid.
-- One function serves both check_availability and booking validation, so the
-- booking path accepts exactly the slots availability would have offered.
--
-- Dates and times are shop-local wall clock; conversion to timestamptz happens
-- here using the shop's timezone. p_time_from / p_time_to filter the *start*
-- time each day (e.g. "afternoons"). Lead time and horizon arrive pre-computed
-- as p_earliest / p_latest so callers control "now".
create function candidate_slots(
  p_shop_id               uuid,
  p_service_id            uuid,
  p_stylist_id            uuid,         -- null = anyone who offers the service
  p_from_date             date,
  p_to_date               date,
  p_time_from             time,         -- null = from opening
  p_time_to               time,         -- null = until closing
  p_earliest              timestamptz,
  p_latest                timestamptz,
  p_ignore_appointment_id uuid default null  -- the appointment being rescheduled doesn't block itself
) returns table (
  stylist_id    uuid,
  starts_at     timestamptz,
  ends_at       timestamptz,
  blocked_until timestamptz,
  day_load      int            -- stylist's bookings that day, for "anyone" tie-breaks
)
language sql stable as $$
  with cfg as (
    select s.timezone                               as tz,
           make_interval(mins => s.buffer_minutes)  as buf,
           make_interval(mins => sv.duration_minutes) as dur
    from shops s
    join services sv on sv.shop_id = s.id
    where s.id = p_shop_id and sv.id = p_service_id
      and not sv.requires_consult            -- consult-only services have no slots, ever
  ),
  days as (
    select d::date as day from generate_series(p_from_date, p_to_date, interval '1 day') d
  ),
  -- Working window per stylist per day: shop hours intersected with stylist hours.
  windows as (
    select sh.stylist_id, days.day,
           (days.day + greatest(sh.starts_at, h.opens_at)) at time zone cfg.tz as win_start,
           (days.day + least(sh.ends_at, h.closes_at))    at time zone cfg.tz as win_end
    from cfg
    cross join days
    join shop_hours h        on h.shop_id = p_shop_id and h.weekday = extract(isodow from days.day)
    join stylist_hours sh    on sh.shop_id = p_shop_id and sh.weekday = h.weekday
    join stylists st         on st.id = sh.stylist_id and st.active
    join stylist_services ss on ss.stylist_id = sh.stylist_id and ss.service_id = p_service_id
    where p_stylist_id is null or sh.stylist_id = p_stylist_id
  ),
  -- The service must finish by close; the buffer may run past it.
  cands as (
    select w.stylist_id, w.day, t as starts_at,
           t + cfg.dur           as ends_at,
           t + cfg.dur + cfg.buf as blocked_until
    from windows w
    cross join cfg
    cross join lateral generate_series(w.win_start, w.win_end - cfg.dur, interval '15 minutes') t
  )
  select c.stylist_id, c.starts_at, c.ends_at, c.blocked_until,
         (select count(*)::int from appointments a
           where a.stylist_id = c.stylist_id and a.status = 'booked'
             and a.id is distinct from p_ignore_appointment_id
             and (a.starts_at at time zone cfg.tz)::date = c.day) as day_load
  from cands c
  cross join cfg
  where c.starts_at between p_earliest and p_latest
    and (p_time_from is null or (c.starts_at at time zone cfg.tz)::time >= p_time_from)
    and (p_time_to   is null or (c.starts_at at time zone cfg.tz)::time <  p_time_to)
    -- same overlap test the exclusion constraint applies, buffer included
    and not exists (
      select 1 from appointments a
      where a.stylist_id = c.stylist_id and a.status = 'booked'
        and a.id is distinct from p_ignore_appointment_id
        and a.time_range && tstzrange(c.starts_at, c.blocked_until, '[)')
    )
  order by c.starts_at, day_load, c.stylist_id
$$;

-- migrate:down

drop function candidate_slots(uuid, uuid, uuid, date, date, time, time, timestamptz, timestamptz, uuid);
