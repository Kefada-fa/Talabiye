-- Step 13.2: invoice PDFs.
--   Storage bucket "invoices" — PRIVATE. Files "<shop id>/<order id>/<kind>-<fingerprint>.pdf", made and read ONLY by
--   the server (secret key): no policy for anyone. Members download through the back office (their session is checked
--   first); the private link (13.3) the same way. The fingerprint covers everything drawn on the PDF, so any change
--   (items, totals, payment, refund, status, cancel, policy…) makes a new file.
--   Reserved addresses: render (the PDF maker's page), invoice, invoices.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('invoices', 'invoices', false, 5242880, array['application/pdf'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

alter table public.shops
  add constraint shops_slug_not_reserved_step13 check (slug not in ('render', 'invoice', 'invoices')) not valid;
