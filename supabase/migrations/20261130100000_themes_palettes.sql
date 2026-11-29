-- =====================================================================
-- Step 10.2: themes, colour palettes, "Try on my shop"
-- =====================================================================
--   1. shops.theme_settings: exact shape check
--        { "palette": "<preset id>" | "custom",
--          "custom": { "mode": "light"|"dark", "main": "#RRGGBB", "accent": "#RRGGBB" } }
--      (palette ids live in the app's theme config: unknown id = the
--      theme's first palette; contrast is fixed by the app, never stored)
--   2. Step 8 colours (primary_color / accent_color) MOVE into the custom
--      palette, then the old columns are removed: ONE place for colours.
--   3. shop_theme_previews: private 30-minute "Try on my shop" links.
--      Only the owner who made it can read it; made only through
--      create_theme_preview() (owners).
-- Theme + theme_settings are saved by owners with their own session (RLS
-- "Owners can update their shops"; staff can read, not change).
-- =====================================================================


-- =====================================================================
-- 1. THEME SETTINGS SHAPE
-- =====================================================================
create function private.theme_settings_ok(p jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select p is not null
    and jsonb_typeof(p) = 'object'
    and not exists (select 1 from jsonb_object_keys(p) k where k not in ('palette', 'custom'))
    and (not (p ? 'palette')
         or (jsonb_typeof(p -> 'palette') = 'string' and (p ->> 'palette') ~ '^[a-z0-9-]{1,30}$'))
    and (not (p ? 'custom')
         or (jsonb_typeof(p -> 'custom') = 'object'
             and not exists (select 1 from jsonb_object_keys(p -> 'custom') k where k not in ('mode', 'main', 'accent'))
             and (not ((p -> 'custom') ? 'mode')
                  or (jsonb_typeof(p -> 'custom' -> 'mode') = 'string' and (p -> 'custom' ->> 'mode') in ('light', 'dark')))
             and (not ((p -> 'custom') ? 'main')
                  or (jsonb_typeof(p -> 'custom' -> 'main') = 'string' and (p -> 'custom' ->> 'main') ~ '^#[0-9A-Fa-f]{6}$'))
             and (not ((p -> 'custom') ? 'accent')
                  or (jsonb_typeof(p -> 'custom' -> 'accent') = 'string' and (p -> 'custom' ->> 'accent') ~ '^#[0-9A-Fa-f]{6}$'))));
$$;

revoke all on function private.theme_settings_ok(jsonb) from public, anon, authenticated;
grant execute on function private.theme_settings_ok(jsonb) to authenticated, service_role;


-- =====================================================================
-- 2. STEP 8 COLOURS → CUSTOM PALETTE (then the old columns go)
-- =====================================================================
update public.shops
   set theme_settings = jsonb_build_object(
         'palette', 'custom',
         'custom', jsonb_strip_nulls(jsonb_build_object(
           'mode', 'light',
           'main', upper(primary_color),
           'accent', upper(accent_color))))
 where primary_color is not null or accent_color is not null;

alter table public.shops
  add constraint shops_theme_settings_shape check (private.theme_settings_ok(theme_settings));

alter table public.shops
  drop column primary_color,
  drop column accent_color;


-- =====================================================================
-- 3. "TRY ON MY SHOP" PREVIEWS (private, 30 minutes)
-- =====================================================================
create table public.shop_theme_previews (
  id              uuid primary key default gen_random_uuid(),   -- the secret in the link
  created_at      timestamptz not null default now(),
  shop_id         uuid not null references public.shops (id) on delete cascade,
  created_by      uuid not null references auth.users (id) on delete cascade,
  theme           text not null check (theme in ('atelier', 'glow', 'pulse', 'menu', 'bloom')),
  theme_settings  jsonb not null default '{}'::jsonb check (private.theme_settings_ok(theme_settings)),
  expires_at      timestamptz not null default now() + interval '30 minutes'
);
create index shop_theme_previews_shop on public.shop_theme_previews (shop_id, expires_at);

alter table public.shop_theme_previews enable row level security;

-- Only the owner who made it, while it lasts, and only while still an owner.
create policy "Owners can view their own live theme previews"
  on public.shop_theme_previews for select to authenticated
  using (created_by = (select auth.uid()) and expires_at > now() and private.is_shop_owner(shop_id));

revoke all on public.shop_theme_previews from public, anon, authenticated;
grant select on public.shop_theme_previews to authenticated;
grant all on public.shop_theme_previews to service_role;

-- Makes a preview link (owners). Old previews of the shop are cleaned up;
-- at most 20 live previews per shop.
create function public.create_theme_preview(p_shop_id uuid, p_theme text, p_settings jsonb)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_shop_id is null or not private.is_shop_owner(p_shop_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_theme is null or p_theme not in ('atelier', 'glow', 'pulse', 'menu', 'bloom') then
    raise exception 'Unknown theme' using errcode = '23514';
  end if;
  if not private.theme_settings_ok(coalesce(p_settings, '{}'::jsonb)) then
    raise exception 'Broken colour settings' using errcode = '23514';
  end if;

  delete from public.shop_theme_previews where shop_id = p_shop_id and expires_at <= now();
  if (select count(*) from public.shop_theme_previews where shop_id = p_shop_id) >= 20 then
    raise exception 'Too many previews. Please wait a few minutes.' using errcode = '54000';
  end if;

  insert into public.shop_theme_previews (shop_id, created_by, theme, theme_settings)
  values (p_shop_id, (select auth.uid()), p_theme, coalesce(p_settings, '{}'::jsonb))
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.create_theme_preview(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.create_theme_preview(uuid, text, jsonb) to authenticated, service_role;
