-- =====================================================================
-- Step 11 Part D: verified reviews — ONE review per delivered / picked-up order
-- =====================================================================
-- Before: one review per item of a PAID order (product_reviews).
-- Now:
--   * order_reviews: one per order, only once it was delivered or picked up
--     (never cancelled / refused / returned, never a table round). 1–5 stars,
--     optional text (≤ 1000), up to 3 photos, the name shown as "Rami K." or
--     nothing (= Anonymous), status pending / approved / hidden, owner reply.
--   * order_review_items: optional thumbs up / down per item of the order.
--   * Written ONLY by the server (review_send, after the review page's secret
--     token) and by OWNERS (review_decide, review_reply). Members read.
--   * The public reads ONLY order_reviews_public: approved reviews of active
--     shops with reviews on — never the order, customer, phone or thumbs down.
--   * Photos: bucket "review-photos" (public read, 300 KB, WebP / JPEG),
--     uploaded ONLY by the server (no upload policy for anyone), file names
--     <shop>/<random uuid>.<webp|jpg>. Only approved reviews list them.
--   * Old per-item reviews are converted (stars = their average, thumbs up for
--     items rated 4–5, down for 1–2), "Review highlight" sections keep pointing
--     at the converted review, then product_reviews / submit_review go.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. TABLES
-- ---------------------------------------------------------------------
create table public.order_reviews (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  shop_id     uuid not null references public.shops (id) on delete cascade,
  order_id    uuid not null unique,
  stars       smallint not null check (stars between 1 and 5),
  text        text check (char_length(text) between 1 and 1000),
  name_shown  text check (char_length(name_shown) between 1 and 40),   -- null = Anonymous
  photos      text[] not null default '{}' check (cardinality(photos) <= 3),
  status      text not null default 'pending' check (status in ('pending', 'approved', 'hidden')),
  decided_at  timestamptz,
  decided_by  uuid,
  reply       text check (char_length(reply) between 1 and 500),
  replied_at  timestamptz,
  replied_by  uuid,
  foreign key (order_id, shop_id) references public.orders (id, shop_id) on delete cascade,
  unique (id, shop_id)
);
create index order_reviews_shop_idx on public.order_reviews (shop_id, status, created_at desc);

create table public.order_review_items (
  review_id   uuid not null,
  shop_id     uuid not null,
  product_id  uuid not null,
  thumb       text not null check (thumb in ('up', 'down')),
  primary key (review_id, product_id),
  foreign key (review_id, shop_id) references public.order_reviews (id, shop_id) on delete cascade,
  foreign key (product_id, shop_id) references public.products (id, shop_id) on delete cascade
);
create index order_review_items_product_idx on public.order_review_items (product_id) where thumb = 'up';

alter table public.order_reviews      enable row level security;
alter table public.order_review_items enable row level security;
create policy "Members read their shop's reviews"
  on public.order_reviews for select to authenticated using (private.is_shop_member(shop_id));
create policy "Members read their shop's review thumbs"
  on public.order_review_items for select to authenticated using (private.is_shop_member(shop_id));

revoke all on public.order_reviews, public.order_review_items from public, anon, authenticated;
grant select on public.order_reviews, public.order_review_items to authenticated;
grant all on public.order_reviews, public.order_review_items to service_role;

-- What the PUBLIC may see: approved reviews of active shops with reviews on.
-- `liked` = the items the customer gave a thumbs up (visible items only).
create view public.order_reviews_public
with (security_barrier = true)
as
select r.id, r.created_at, r.shop_id, r.stars, r.name_shown, r.text, r.photos, r.reply, r.replied_at,
       coalesce((select array_agg(i.product_id order by i.product_id)
                 from public.order_review_items i
                 join public.products p on p.id = i.product_id
                 where i.review_id = r.id and i.thumb = 'up' and p.is_active), '{}'::uuid[]) as liked
from public.order_reviews r
join public.shops s on s.id = r.shop_id
where r.status = 'approved' and s.is_active and s.reviews_on;
revoke all on public.order_reviews_public from public, anon, authenticated;
grant select on public.order_reviews_public to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2. STORAGE: "review-photos" (public read; only the server uploads)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('review-photos', 'review-photos', true, 307200, array['image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------
-- 3. HELPERS
-- ---------------------------------------------------------------------
-- Can this order be reviewed NOW? Delivered or picked up, never cancelled /
-- refused / returned, never a table round; the shop active with reviews on.
create function private.can_review(o public.orders)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select o.table_bill_id is null
     and o.stage in ('delivered', 'picked_up')
     and o.status not in ('cancelled', 'refused')
     and exists (select 1 from public.shops s where s.id = o.shop_id and s.is_active and s.reviews_on)
$$;
revoke all on function private.can_review(public.orders) from public, anon, authenticated;

-- "Rami Khoury" → "Rami K." (first name + first letter of the last word).
create function private.short_name(p text)
returns text
language sql immutable set search_path = ''
as $$
  select nullif(left(
    split_part(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')), ' ', 1)
    || case when btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')) like '% %'
            then ' ' || upper(left(regexp_replace(btrim(regexp_replace(p, '\s+', ' ', 'g')), '^.* ', ''), 1)) || '.'
            else '' end, 40), '')
$$;
revoke all on function private.short_name(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. CONVERT the old per-item reviews (only demo shops have them)
-- ---------------------------------------------------------------------
create temporary table review_map on commit drop as
select pr.id as old_id,
       first_value(pr.id) over (partition by pr.order_id
                                order by (pr.status = 'approved') desc, pr.created_at, pr.id) as new_id
from public.product_reviews pr;

insert into public.order_reviews (id, created_at, shop_id, order_id, stars, text, name_shown, status, decided_at)
select (array_agg(pr.id order by (pr.status = 'approved') desc, pr.created_at, pr.id))[1],
       min(pr.created_at), pr.shop_id, pr.order_id,
       greatest(1, least(5, round(avg(pr.rating))))::smallint,
       left((array_agg(nullif(btrim(pr.text), '') order by pr.created_at) filter (where nullif(btrim(pr.text), '') is not null))[1], 1000),
       private.short_name((array_agg(pr.reviewer_name order by pr.created_at))[1]),
       case when bool_or(pr.status = 'approved') then 'approved'
            when bool_and(pr.status = 'hidden') then 'hidden'
            else 'pending' end,
       case when bool_or(pr.status <> 'pending') then now() end
from public.product_reviews pr
group by pr.shop_id, pr.order_id;

insert into public.order_review_items (review_id, shop_id, product_id, thumb)
select m.new_id, pr.shop_id, pr.product_id, case when pr.rating >= 4 then 'up' else 'down' end
from public.product_reviews pr
join review_map m on m.old_id = pr.id
where pr.rating <> 3
on conflict (review_id, product_id) do nothing;

-- "Review highlight" sections that pointed at another review of the same order.
do $$
declare
  m record;
begin
  for m in select distinct old_id, new_id from review_map where old_id <> new_id loop
    update public.shops
       set sections = replace(sections::text, m.old_id::text, m.new_id::text)::jsonb
     where sections is not null and sections::text like '%' || m.old_id::text || '%';
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 5. THE REVIEW PAGE (SERVER-ONLY)
-- ---------------------------------------------------------------------
-- What the page needs, found by the order's secret review token: the items
-- (name, option, photo — never prices), the name it would show ("Rami K."),
-- whether the shop checks reviews first, and the review if already sent.
-- Null = wrong token / shop off / not delivered yet and no review.
create or replace function public.review_order(p_token text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o   public.orders%rowtype;
  s   public.shops%rowtype;
  r   public.order_reviews%rowtype;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{48}$' then
    return null;
  end if;
  select ord.* into o from public.order_review_tokens t join public.orders ord on ord.id = t.order_id where t.token = p_token;
  if not found then
    return null;
  end if;
  select * into s from public.shops where id = o.shop_id;
  if not s.is_active or not s.reviews_on then
    return null;
  end if;
  select * into r from public.order_reviews where order_id = o.id;
  if r.id is null and not private.can_review(o) then
    return null;
  end if;
  return jsonb_build_object(
    'shop_id', s.id,
    'shop_slug', s.slug,
    'order_number', o.display_number,
    'need_approval', s.reviews_need_approval,
    'name_short', (select private.short_name(c.name) from public.customers c where c.id = o.customer_id),
    'review', case when r.id is null then null else jsonb_build_object(
        'stars', r.stars, 'text', r.text, 'name_shown', r.name_shown, 'photos', to_jsonb(r.photos),
        'status', r.status, 'reply', r.reply, 'created_at', r.created_at) end,
    'items', (select coalesce(jsonb_agg(x.v order by x.at), '[]'::jsonb) from (
        select distinct on (i.product_id) i.created_at as at,
               jsonb_build_object('product_id', i.product_id, 'name', i.name, 'option_label', i.option_label, 'photo', i.photo) as v
        from public.order_items i
        where i.order_id = o.id and i.product_id is not null
        order by i.product_id, i.created_at) x)
  );
end;
$$;
revoke all on function public.review_order(text) from public, anon, authenticated;
grant execute on function public.review_order(text) to service_role;

-- Saves THE review of an order (SERVER-ONLY: the app checked the rate limit
-- and uploaded the photos with the server key). Refusals = a code first:
-- review_closed, review_done, review_stars, review_text, review_thumbs, review_photos.
create function public.review_send(p_token text, p_stars integer, p_text text, p_show_name boolean,
                                   p_thumbs jsonb, p_photos text[])
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o        public.orders%rowtype;
  s        public.shops%rowtype;
  v_text   text := nullif(btrim(coalesce(p_text, '')), '');
  v_photos text[] := coalesce(p_photos, '{}');
  v_id     uuid;
  v_status text;
  v_pair   record;
  v_path   text;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{48}$' then
    raise exception 'review_closed: This review link is not valid' using errcode = 'P0001';
  end if;
  select ord.* into o from public.order_review_tokens t join public.orders ord on ord.id = t.order_id where t.token = p_token
  for update of ord;
  if not found then
    raise exception 'review_closed: This review link is not valid' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.order_reviews where order_id = o.id) then
    raise exception 'review_done: You already reviewed this order' using errcode = 'P0001';
  end if;
  if not private.can_review(o) then
    raise exception 'review_closed: This order can''t be reviewed' using errcode = 'P0001';
  end if;
  select * into s from public.shops where id = o.shop_id;

  if p_stars is null or p_stars not between 1 and 5 then
    raise exception 'review_stars: Please choose 1 to 5 stars' using errcode = 'P0001';
  end if;
  if char_length(coalesce(v_text, '')) > 1000 then
    raise exception 'review_text: Your review is too long (max 1000 characters)' using errcode = 'P0001';
  end if;
  if cardinality(v_photos) > 3 then
    raise exception 'review_photos: Up to 3 photos' using errcode = 'P0001';
  end if;
  foreach v_path in array v_photos loop
    if v_path !~ ('^' || o.shop_id || '/[0-9a-f-]{36}\.(webp|jpg)$')
       or exists (select 1 from public.order_reviews x where v_path = any (x.photos)) then
      raise exception 'review_photos: Photo not accepted' using errcode = 'P0001';
    end if;
  end loop;
  if p_thumbs is not null and jsonb_typeof(p_thumbs) <> 'object' then
    raise exception 'review_thumbs: Not valid' using errcode = 'P0001';
  end if;
  for v_pair in select key, value from jsonb_each(coalesce(p_thumbs, '{}'::jsonb)) loop
    if v_pair.key !~ '^[0-9a-f-]{36}$' or (v_pair.value #>> '{}') not in ('up', 'down')
       or not exists (select 1 from public.order_items i where i.order_id = o.id and i.product_id::text = v_pair.key) then
      raise exception 'review_thumbs: This item was not part of your order' using errcode = 'P0001';
    end if;
  end loop;

  v_status := case when s.reviews_need_approval then 'pending' else 'approved' end;
  insert into public.order_reviews (shop_id, order_id, stars, text, name_shown, photos, status)
  values (o.shop_id, o.id, p_stars, v_text,
          case when p_show_name then (select private.short_name(c.name) from public.customers c where c.id = o.customer_id) end,
          v_photos, v_status)
  returning id into v_id;
  insert into public.order_review_items (review_id, shop_id, product_id, thumb)
  select v_id, o.shop_id, key::uuid, value #>> '{}' from jsonb_each(coalesce(p_thumbs, '{}'::jsonb));
  return jsonb_build_object('review_id', v_id, 'status', v_status);
end;
$$;
revoke all on function public.review_send(text, integer, text, boolean, jsonb, text[]) from public, anon, authenticated;
grant execute on function public.review_send(text, integer, text, boolean, jsonb, text[]) to service_role;

-- ---------------------------------------------------------------------
-- 6. OWNERS: approve / hide, reply
-- ---------------------------------------------------------------------
create function public.review_decide(p_review_id uuid, p_status text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_shop uuid;
begin
  select shop_id into v_shop from public.order_reviews where id = p_review_id;
  if v_shop is null or not private.is_shop_owner(v_shop) then
    raise exception 'Only the shop owner can do this' using errcode = '42501';
  end if;
  if p_status not in ('approved', 'hidden') then
    raise exception 'Choose Show or Hide' using errcode = '22023';
  end if;
  update public.order_reviews
     set status = p_status, decided_at = now(), decided_by = auth.uid()
   where id = p_review_id;
  return jsonb_build_object('review_id', p_review_id, 'status', p_status);
end;
$$;

create function public.review_reply(p_review_id uuid, p_text text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_shop uuid;
  v_text text := nullif(btrim(coalesce(p_text, '')), '');
begin
  select shop_id into v_shop from public.order_reviews where id = p_review_id;
  if v_shop is null or not private.is_shop_owner(v_shop) then
    raise exception 'Only the shop owner can do this' using errcode = '42501';
  end if;
  if char_length(coalesce(v_text, '')) > 500 then
    raise exception 'Your reply is too long (max 500 characters)' using errcode = '22023';
  end if;
  if private.has_html_tag(v_text) then
    raise exception 'Please remove the HTML tags from your reply' using errcode = '22023';
  end if;
  update public.order_reviews
     set reply = v_text,
         replied_at = case when v_text is null then null else now() end,
         replied_by = case when v_text is null then null else auth.uid() end
   where id = p_review_id;
  return jsonb_build_object('review_id', p_review_id, 'reply', v_text);
end;
$$;
revoke all on function public.review_decide(uuid, text), public.review_reply(uuid, text) from public, anon;
grant execute on function public.review_decide(uuid, text), public.review_reply(uuid, text) to authenticated, service_role;

-- The "Ask for a review" link (members): only once the order can be reviewed
-- and has no review yet. Makes the token the first time.
drop function public.order_review_token(uuid);
create function public.order_review_token(p_order_id uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype;
begin
  select * into o from public.orders where id = p_order_id;
  if o.id is null or not private.is_shop_member(o.shop_id) then
    raise exception 'Order not found' using errcode = '42501';
  end if;
  if not private.can_review(o) or exists (select 1 from public.order_reviews where order_id = o.id) then
    return null;
  end if;
  return private.review_token_for(o.id, o.shop_id);
end;
$$;
revoke all on function public.order_review_token(uuid) from public, anon;
grant execute on function public.order_review_token(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7. READERS THAT USED THE OLD TABLE (same as before, review lines changed)
-- ---------------------------------------------------------------------
-- Page sections: a highlighted review must be an APPROVED review of the shop.
create or replace function private.sections_problem(p_shop_id uuid, p jsonb)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_obj   jsonb;
  v_pair  record;
  v_shop  text := p_shop_id::text;
begin
  if p is null then
    return null;
  end if;
  if jsonb_typeof(p) <> 'array' then
    return 'Sections must be a list';
  end if;
  if jsonb_array_length(p) > 30 then
    return 'A shop page can have at most 30 sections';
  end if;
  if pg_column_size(p) > 120000 then
    return 'The shop page is too big';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p) s
    where jsonb_typeof(s) <> 'object'
       or jsonb_typeof(s -> 'id') <> 'string' or (s ->> 'id') !~ '^[a-z0-9-]{1,40}$'
       or jsonb_typeof(s -> 'visible') <> 'boolean'
       or jsonb_typeof(s -> 'content') <> 'object'
       or (s ->> 'type') not in ('announcement', 'highlights', 'hero', 'category_tiles', 'product_row',
                                 'lookbook', 'promo_banner', 'occasions', 'shade_finder', 'flash_deal',
                                 'steps', 'trust_badges', 'review_highlight', 'about', 'contact',
                                 'footer_links', 'welcome', 'all_items', 'specials')
  ) then
    return 'Unknown or broken section';
  end if;
  if (select count(distinct s ->> 'id') from jsonb_array_elements(p) s) <> jsonb_array_length(p) then
    return 'Two sections have the same id';
  end if;
  if exists (select 1 from jsonb_array_elements(p) s
             where s ->> 'type' = 'hero' and jsonb_typeof(s -> 'content' -> 'slides') = 'array'
               and jsonb_array_length(s -> 'content' -> 'slides') > 5) then
    return 'A big banner can have at most 5 photos';
  end if;
  if (select count(*) from jsonb_array_elements(p) s where s ->> 'type' = 'welcome') > 1
     or (select count(*) from jsonb_array_elements(p) s where s ->> 'type' = 'all_items') > 1 then
    return 'Only one Welcome text and one All items section';
  end if;
  if (select count(*) from jsonb_array_elements(p) s where s ->> 'type' = 'specials') > 1 then
    return 'Only one Today''s specials section';
  end if;
  if not private.is_plain_json(p) then
    return 'Texts can''t contain HTML';
  end if;

  for v_obj in select v from jsonb_path_query(p, 'lax $.**') v where jsonb_typeof(v) = 'object' loop
    for v_pair in select key, value from jsonb_each(v_obj) loop
      if v_pair.key ~* '(link|href)$' and jsonb_typeof(v_pair.value) = 'string' and (v_pair.value #>> '{}') <> '' then
        if not private.is_safe_link(v_pair.value #>> '{}') then
          return 'Links must be a page of your shop or start with https://';
        end if;
      elsif v_pair.key ~* '(photo|poster|image)$' and jsonb_typeof(v_pair.value) = 'string' and (v_pair.value #>> '{}') <> '' then
        if (v_pair.value #>> '{}') !~ ('^' || v_shop || '/section-[A-Za-z0-9-]{1,64}\.(webp|jpg|png)$') then
          return 'Photos must be uploaded to your own shop';
        end if;
      elsif v_pair.key ~* 'video$' and jsonb_typeof(v_pair.value) = 'string' and (v_pair.value #>> '{}') <> '' then
        if (v_pair.value #>> '{}') !~ ('^' || v_shop || '/hero/[A-Za-z0-9-]{1,64}\.(mp4|webm)$') then
          return 'Videos must be uploaded to your own shop';
        end if;
      elsif v_pair.key = 'review_id' and jsonb_typeof(v_pair.value) = 'string' then
        if not exists (select 1 from public.order_reviews r
                       where r.id::text = (v_pair.value #>> '{}') and r.shop_id = p_shop_id and r.status = 'approved') then
          return 'Only approved reviews of your shop can be shown';
        end if;
      end if;
    end loop;
  end loop;
  return null;
end;
$$;

-- Tracking page: "Rate your order" once delivered / picked up and not rated yet.
create or replace function private.track_view(o public.orders)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  s        public.shops%rowtype;
  v_dep    numeric := case when o.deposit_status = 'paid' then o.deposit_amount else 0 end;
  v_driver_name  text;
  v_driver_phone text;
  v_courier text;
  v_review text;
begin
  select * into s from public.shops where id = o.shop_id;
  -- Who brings it: a company (never named) or the shop's own driver.
  v_courier := case
    when o.method <> 'delivery' then null
    when o.driver_id is not null then 'own'
    when o.company_id is not null or exists (select 1 from public.order_handovers h where h.id = o.handover_id and h.kind = 'company') then 'company'
    when s.delivery_by in ('company', 'own') then s.delivery_by
  end;
  if o.driver_id is not null and o.stage = 'out_for_delivery' then
    select split_part(btrim(d.name), ' ', 1), d.phone into v_driver_name, v_driver_phone from public.delivery_drivers d where d.id = o.driver_id;
  end if;
  if private.can_review(o) and not exists (select 1 from public.order_reviews r where r.order_id = o.id) then
    v_review := private.review_token_for(o.id, o.shop_id);
  end if;
  return jsonb_build_object(
    'id', o.id,
    'shop_id', o.shop_id,
    'number', o.display_number,
    'created_at', o.created_at,
    'status', o.status,
    'stage', o.stage,
    'stage_at', o.stage_at,
    'method', o.method,
    'language', o.customer_language,
    'first_name', (select split_part(btrim(c.name), ' ', 1) from public.customers c where c.id = o.customer_id),
    'courier', v_courier,
    'driver', case when v_driver_name is not null then jsonb_build_object('name', v_driver_name, 'phone', v_driver_phone) end,
    'payment', o.payment_method,
    'whish', case when o.payment_method = 'whish' then jsonb_build_object(
        'status', o.whish_status, 'due_at', o.whish_due_at, 'proofs', cardinality(o.whish_proofs),
        'name', s.whish_name, 'number', s.whish_number) end,
    'deposit', jsonb_build_object('status', o.deposit_status, 'amount', o.deposit_amount),
    'to_pay', case when o.status = 'paid' then 0 else greatest(0, o.total - v_dep) end,
    'fulfil_date', o.fulfil_date,
    'fulfil_time', o.fulfil_time,
    'subtotal', o.subtotal,
    'discount', o.discount,
    'delivery_fee', o.delivery_fee,
    'extra_fees', o.extra_fees,
    'tva', case when o.tva_amount > 0 then jsonb_build_object(
        'rate', o.tva_rate, 'included', o.tva_included, 'amount', o.tva_amount, 'added', o.tva_added) end,
    'total', o.total,
    'address', case when o.method = 'delivery' then jsonb_build_object(
        'governorate', o.governorate, 'district', o.district, 'city', o.city, 'neighbourhood', o.neighbourhood,
        'area_name', o.area_name, 'street', o.street, 'building', o.building, 'floor', o.floor,
        'apartment', o.apartment, 'details', o.details, 'landmark', o.landmark) end,
    'lines', (select coalesce(jsonb_agg(jsonb_build_object(
                'name', i.name, 'option', i.option_label, 'quantity', i.quantity,
                'total', round(i.unit_price * i.quantity, 2), 'photo', i.photo,
                'product_id', i.product_id, 'variant_id', i.variant_id)
              order by i.created_at), '[]'::jsonb)
              from public.order_items i where i.order_id = o.id),
    'review_token', v_review,
    'returned', o.stage = 'returned',
    'cancelled', o.status in ('cancelled', 'refused')
  );
end;
$$;

-- My orders: "Rate it" with the same rule.
create or replace function public.my_orders(p_shop_id uuid, p_device text, p_ip text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_customer uuid;
  c          public.customers%rowtype;
  v_reviews  boolean;
begin
  perform private.hit('my', p_ip);
  v_customer := private.device_customer(p_shop_id, p_device);
  if v_customer is null then
    return null;
  end if;
  select * into c from public.customers where id = v_customer;
  select reviews_on into v_reviews from public.shops where id = p_shop_id;
  return jsonb_build_object(
    'first_name', split_part(btrim(c.name), ' ', 1),
    'phone_end', right(c.phone, 3),
    'orders', (select coalesce(jsonb_agg(x.v order by x.at desc), '[]'::jsonb) from (
        select o.created_at as at, jsonb_build_object(
          'number', o.display_number,
          'created_at', o.created_at,
          'method', o.method,
          'table', (select t.name from public.table_bills b join public.shop_tables t on t.id = b.table_id where b.id = o.table_bill_id),
          'status', o.status,
          'stage', o.stage,
          'total', o.total,
          'track_token', case when o.table_bill_id is null then o.track_token end,
          'items', (select coalesce(jsonb_agg(jsonb_build_object(
                      'name', i.name, 'option', i.option_label, 'quantity', i.quantity,
                      'unit_price', i.unit_price, 'photo', i.photo,
                      'product_id', i.product_id, 'variant_id', i.variant_id) order by i.created_at), '[]'::jsonb)
                    from public.order_items i where i.order_id = o.id),
          'rated', exists (select 1 from public.order_reviews r where r.order_id = o.id),
          'review_token', case
            when v_reviews and private.can_review(o)
             and not exists (select 1 from public.order_reviews r where r.order_id = o.id)
            then private.review_token_for(o.id, o.shop_id) end
        ) as v
        from public.orders o
        where o.customer_id = v_customer and o.shop_id = p_shop_id
          and not (o.status = 'cancelled' and o.kitchen_state = 'held')
        order by o.created_at desc
        limit 50) x),
    'addresses', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id, 'label', a.label, 'governorate', a.governorate, 'district', a.district, 'city', a.city,
        'neighbourhood', a.neighbourhood, 'area_name', a.area_name, 'street', a.street, 'building', a.building,
        'floor', a.floor, 'apartment', a.apartment, 'details', a.details, 'landmark', a.landmark)
        order by a.last_used_at desc), '[]'::jsonb)
      from public.customer_addresses a where a.customer_id = v_customer and a.shop_id = p_shop_id)
  );
end;
$$;


-- ---------------------------------------------------------------------
-- 8. THE OLD PER-ITEM REVIEWS GO (converted above)
-- ---------------------------------------------------------------------
drop view public.product_reviews_public;
drop function public.submit_review(text, uuid, integer, text, text);
drop table public.product_reviews;
