-- =====================================================================
-- Table rounds waiting for a staff OK expire IN THE BACKGROUND too.
--
-- Until now a held round was cancelled only when someone opened the
-- tables board, sent a round or opened a table bill. Now a job runs every
-- minute (Supabase's pg_cron) for every shop with waiting rounds.
-- Same rule as before: older than the shop's table_hold_minutes →
-- cancelled ("Not confirmed in time"), stock back, an emptied bill frees
-- the table, history says "Round expired" by "System".
--
-- If pg_cron isn't available (e.g. a local test database), the job is
-- skipped with a notice; the old "on open" checks still work.
-- =====================================================================

create function private.expire_all_held_rounds()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  s   uuid;
  v_n integer := 0;
begin
  for s in
    select distinct o.shop_id from public.orders o
    where o.kitchen_state = 'held' and o.status = 'unconfirmed'
  loop
    v_n := v_n + private.expire_held_rounds(s);
  end loop;
  return v_n;
end;
$$;

revoke all on function private.expire_all_held_rounds() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'expire-held-table-rounds';
    perform cron.schedule('expire-held-table-rounds', '* * * * *', 'select private.expire_all_held_rounds()');
  else
    raise notice 'pg_cron is not available here: held table rounds expire when the board, a round or a bill page is opened.';
  end if;
end;
$$;
