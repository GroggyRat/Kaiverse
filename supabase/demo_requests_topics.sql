-- Run once, before the December 2026 website update goes live: lets the form save the new topics.
alter table public.demo_requests drop constraint if exists demo_requests_product_check;
alter table public.demo_requests add constraint demo_requests_product_check check (product in ('Drivo', 'A website', 'A display screen', 'An automation', 'Custom software', 'Another KaiTech app', 'KaiWorkforce', 'BillZilla', 'KaiInspect', 'Not sure yet'));
