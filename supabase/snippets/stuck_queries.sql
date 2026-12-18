-- When the SQL Editor says "Unable to reach the server" on a migration:
-- 1) Run ONLY this first part. It lists what is still running / waiting in your database (oldest first).
--    A line whose "query" starts like the migration you tried (e.g. "-- Step 14.3 fix") is an earlier try still stuck.
select pid,
       state,
       now() - query_start                    as running_for,
       wait_event_type,
       pg_blocking_pids(pid)                  as blocked_by,
       left(regexp_replace(query, '\s+', ' ', 'g'), 120) as query
  from pg_stat_activity
 where datname = current_database()
   and pid <> pg_backend_pid()
   and state <> 'idle'
 order by query_start;

-- 2) Stop ONE stuck try: put its pid number below (from the list above), select only that line and run it.
--    Only stop lines that are YOUR earlier migration tries (or what they are "blocked_by"), never anything you don't know.
-- select pg_cancel_backend(12345);
