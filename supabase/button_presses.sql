-- Every press of the "Delete this website" button on kaitechfj.com. Run once in the Supabase SQL editor.
-- No IP address, name or cookie is stored. The website's public key can call log_button_press() and
-- nothing else: it cannot read, change or delete presses.
create table if not exists public.button_presses (
  id         bigint generated always as identity primary key,
  pressed_at timestamptz not null default now(),
  answer     text not null check (answer in ('yes', 'no', 'left')),   -- left = closed the page without choosing
  country    text not null default '' check (char_length(country) <= 2),
  city       text not null default '' check (char_length(city) <= 80),
  device     text not null default '' check (char_length(device) <= 20),
  came_from  text not null default '' check (char_length(came_from) <= 80),
  is_test    boolean not null default false
);
comment on table public.button_presses is 'Presses of the Delete this website button, written by api/press.js in the kaiverse repo.';
create index if not exists button_presses_pressed_at on public.button_presses (pressed_at);
alter table public.button_presses enable row level security;
revoke all on public.button_presses from anon, authenticated;

-- When the last alert went out, so a busy hour sends one summary every 10 minutes and not one email per press.
create table if not exists public.button_press_alerts (
  id        int primary key default 1 check (id = 1),
  last_sent timestamptz not null default '-infinity'
);
insert into public.button_press_alerts (id) values (1) on conflict do nothing;
alter table public.button_press_alerts enable row level security;
revoke all on public.button_press_alerts from anon, authenticated;

-- Saves one press. Returns the figures for an alert when one is due, or null when it is too soon.
create or replace function public.log_button_press(
  p_answer text, p_country text, p_city text, p_device text, p_came_from text, p_test boolean, p_can_alert boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare since timestamptz;
begin
  insert into public.button_presses (answer, country, city, device, came_from, is_test)
  values (p_answer, left(coalesce(p_country, ''), 2), left(coalesce(p_city, ''), 80), left(coalesce(p_device, ''), 20),
          left(coalesce(p_came_from, ''), 80), coalesce(p_test, false));
  if p_test or not p_can_alert then return null; end if;

  select last_sent into since from public.button_press_alerts where id = 1 for update;
  if since > now() - interval '10 minutes' then return null; end if;
  update public.button_press_alerts set last_sent = now() where id = 1;

  return (select jsonb_build_object(
      'new',   count(*) filter (where pressed_at > since),
      'total', count(*),
      'yes',   count(*) filter (where answer = 'yes'),
      'no',    count(*) filter (where answer = 'no'),
      'left',  count(*) filter (where answer = 'left'),
      'today', count(*) filter (where (pressed_at at time zone 'Pacific/Fiji')::date = (now() at time zone 'Pacific/Fiji')::date))
    from public.button_presses where not is_test);
end $$;
revoke all on function public.log_button_press(text, text, text, text, text, boolean, boolean) from public, authenticated;
grant execute on function public.log_button_press(text, text, text, text, text, boolean, boolean) to anon;
