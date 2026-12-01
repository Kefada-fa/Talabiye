-- =====================================================================
-- Create ONE new shop and make you its owner.
--
-- What it does (and nothing else):
--   • adds ONE new shop with the address, name and WhatsApp number below,
--     on the Atelier theme with its default page sections (first palette);
--   • makes the user with the email below its OWNER.
-- What it never does:
--   • it never changes or deletes any other shop (it only INSERTS);
--   • it refuses if the address is taken, reserved, a demo shop's, or badly
--     written — and then NOTHING is saved (the whole file is all-or-nothing).
--
-- How to use:
-- 1. The user must exist: Supabase → Authentication → Users ("Add user",
--    tick "Auto Confirm User") — or use the account you already log in with.
-- 2. Fill in the 4 values below (only here, in the SQL Editor or in your
--    local copy — NEVER commit this file with your email in it).
-- 3. Run the whole file in the Supabase SQL Editor.
-- 4. Afterwards, undo your local edit:  git restore supabase/snippets/create_shop.sql
-- =====================================================================

do $$
declare
  v_email    text := 'YOUR-EMAIL@example.com';  -- 👉 your login email
  v_slug     text := 'your-shop';               -- 👉 shop address: 3–40 lowercase letters, digits, dashes
  v_name     text := 'Your Shop';               -- 👉 shop name (shown on the shop page)
  v_whatsapp text := '70 123 456';              -- 👉 Lebanese MOBILE number (03 / 70 / 71 / 76 / 78 / 79 / 81)

  v_user  uuid;
  v_phone text;
  v_shop  uuid;
begin
  -- ---------- checks (nothing is saved if one fails) ----------
  if v_email = 'YOUR-EMAIL@example.com' or v_slug = 'your-shop' or v_name = 'Your Shop' then
    raise exception 'Please fill in your email, the shop address and the shop name at the top first.';
  end if;

  v_slug := lower(trim(v_slug));
  v_name := trim(v_name);
  if v_slug !~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$' then
    raise exception 'The shop address "%" is not valid: use 3–40 lowercase letters, digits or dashes (no dash at the start or end).', v_slug;
  end if;
  if char_length(v_name) not between 1 and 100 then
    raise exception 'The shop name must be 1–100 characters.';
  end if;
  if v_slug in ('kefada-demo', 'glow-demo', 'pulse-demo', 'menu-demo', 'bloom-demo') then
    raise exception 'The address "%" belongs to a demo shop (seed.sql recreates those). Choose another one.', v_slug;
  end if;
  if exists (select 1 from public.shops where slug = v_slug) then
    raise exception 'A shop with the address "%" already exists. Nothing was changed.', v_slug;
  end if;

  select id into v_user from auth.users where lower(email) = lower(trim(v_email));
  if v_user is null then
    raise exception 'No user with email "%". Create it first in Authentication → Users.', v_email;
  end if;

  begin
    v_phone := private.normalize_lb_phone(v_whatsapp);
  exception when others then
    v_phone := null;
  end;
  if v_phone is null or v_phone !~ '^\+961(3[0-9]{6}|(70|71|76|78|79|81)[0-9]{6})$' then
    raise exception 'The WhatsApp number "%" is not a Lebanese mobile number (e.g. 03 123 456 or 70 123 456).', v_whatsapp;
  end if;

  -- ---------- create the shop ----------
  -- theme Atelier, palette = its first one, sections null = Atelier's
  -- default sections. Not listed in the mall (a platform decision).
  begin
    insert into public.shops (name, slug, whatsapp_number, category_id, theme, theme_settings, sections)
    values (v_name, v_slug, v_phone, (select id from public.shop_categories where slug = 'other'),
            'atelier', '{}'::jsonb, null)
    returning id into v_shop;
  exception
    when check_violation then
      raise exception 'The address "%" is reserved for the platform (e.g. www, app, admin, login). Choose another one.', v_slug;
    when unique_violation then
      raise exception 'A shop with the address "%" already exists. Nothing was changed.', v_slug;
  end;

  -- ---------- you become its owner ----------
  insert into public.shop_members (shop_id, user_id, role) values (v_shop, v_user, 'owner');

  raise notice 'Done: shop "%" created at "%", owner %.', v_name, v_slug, v_email;
end;
$$;

-- Check: the 10 newest shops with their members (the new one is first).
select s.slug, s.name, s.theme, s.whatsapp_number, s.created_at, u.email, m.role
from public.shops s
join public.shop_members m on m.shop_id = s.id
join auth.users u on u.id = m.user_id
order by s.created_at desc
limit 10;
