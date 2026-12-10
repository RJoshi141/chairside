-- Fern & Fade: fictional 3-chair salon. Idempotent: safe to run on a fresh or reset DB.
-- Fixed shop id so the app and evals can reference it via SHOP_ID.

begin;

insert into shops (id, name, timezone, buffer_minutes, phone, address)
values ('f3a0f3a0-0000-4000-8000-000000000001', 'Fern & Fade', 'America/Los_Angeles', 10,
        '(503) 555-0142', '2214 SE Division St, Portland, OR 97202')
on conflict (id) do nothing;

\set shop '''f3a0f3a0-0000-4000-8000-000000000001'''

insert into stylists (shop_id, name, specialty) values
  (:shop, 'Maya',   'Color, balayage'),
  (:shop, 'Jordan', 'Short cuts, fades'),
  (:shop, 'Priya',  'Curly hair, extensions')
on conflict (shop_id, name) do nothing;

insert into services (shop_id, slug, name, duration_minutes, price_cents, requires_consult, is_consult) values
  (:shop, 'mens-cut',             'Men''s cut',            30,   4500,  false, false),
  (:shop, 'fade',                 'Fade',                  45,   5000,  false, false),
  (:shop, 'womens-cut',           'Women''s cut',          60,   7500,  false, false),
  (:shop, 'curly-cut',            'Curly cut',             75,   9000,  false, false),
  (:shop, 'blowout',              'Blowout',               45,   5500,  false, false),
  (:shop, 'single-process-color', 'Single-process color',  90,  12000,  false, false),
  (:shop, 'balayage',             'Balayage',             180,  25000,  false, false),
  (:shop, 'consult',              'Free consult',          15,      0,  false, true),
  (:shop, 'color-correction',     'Color correction',    null,   null,  true,  false),
  (:shop, 'extensions',           'Extensions',          null,   null,  true,  false)
on conflict (shop_id, slug) do nothing;

-- For color-correction / extensions this names who does the consult; they stay unbookable.
insert into stylist_services (shop_id, stylist_id, service_id)
select :shop, st.id, sv.id
from (values
  ('Maya',   'single-process-color'), ('Maya', 'balayage'), ('Maya', 'womens-cut'),
  ('Maya',   'blowout'), ('Maya', 'consult'), ('Maya', 'color-correction'),
  ('Jordan', 'mens-cut'), ('Jordan', 'fade'), ('Jordan', 'womens-cut'),
  ('Priya',  'curly-cut'), ('Priya', 'womens-cut'), ('Priya', 'blowout'),
  ('Priya',  'consult'), ('Priya', 'extensions')
) as m(stylist, service)
join stylists st on st.shop_id = :shop and st.name = m.stylist
join services sv on sv.shop_id = :shop and sv.slug = m.service
on conflict do nothing;

-- Open Tue-Sat, 10am-7pm. ISO weekdays: 2 = Tue ... 6 = Sat.
insert into shop_hours (shop_id, weekday, opens_at, closes_at)
select :shop, d, '10:00', '19:00' from generate_series(2, 6) d
on conflict do nothing;

-- Staggered on purpose so evals hit real gaps:
--   Maya   Tue-Sat 10-7
--   Jordan Tue-Fri 10-7 (off Saturday: no fades on Saturday)
--   Priya  Tue 12-7, Wed-Sat 10-7
insert into stylist_hours (shop_id, stylist_id, weekday, starts_at, ends_at)
select :shop, st.id, h.weekday, h.starts_at::time, h.ends_at::time
from (values
  ('Maya', 2, '10:00', '19:00'), ('Maya', 3, '10:00', '19:00'), ('Maya', 4, '10:00', '19:00'),
  ('Maya', 5, '10:00', '19:00'), ('Maya', 6, '10:00', '19:00'),
  ('Jordan', 2, '10:00', '19:00'), ('Jordan', 3, '10:00', '19:00'), ('Jordan', 4, '10:00', '19:00'),
  ('Jordan', 5, '10:00', '19:00'),
  ('Priya', 2, '12:00', '19:00'), ('Priya', 3, '10:00', '19:00'), ('Priya', 4, '10:00', '19:00'),
  ('Priya', 5, '10:00', '19:00'), ('Priya', 6, '10:00', '19:00')
) as h(stylist, weekday, starts_at, ends_at)
join stylists st on st.shop_id = :shop and st.name = h.stylist
on conflict do nothing;

commit;
