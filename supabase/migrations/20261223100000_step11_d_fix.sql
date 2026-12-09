-- =====================================================================
-- Step 11 Part D fix round
-- =====================================================================
--   1. order_reviews_public gets `rated`: the items the customer gave a
--      thumbs up OR down. Item stars + the item page list use it (owner
--      decision); `liked` (thumbs up only) stays for "Liked: …".
--   2. review_reply: the owner's reply is plain text like the customer's
--      review — any characters accepted, always shown as text (never HTML).
--      500 characters max (table check).
--   3. review_remove_photos(review): OWNERS remove a review's photos. Returns
--      the file paths (the app deletes the files with the server key) and
--      writes a line in the order's history.
-- =====================================================================

-- 1. ------------------------------------------------------------------
create or replace view public.order_reviews_public
with (security_barrier = true)
as
select r.id, r.created_at, r.shop_id, r.stars, r.name_shown, r.text, r.photos, r.reply, r.replied_at,
       coalesce((select array_agg(i.product_id order by i.product_id)
                 from public.order_review_items i
                 join public.products p on p.id = i.product_id
                 where i.review_id = r.id and i.thumb = 'up' and p.is_active), '{}'::uuid[]) as liked,
       coalesce((select array_agg(i.product_id order by i.product_id)
                 from public.order_review_items i
                 join public.products p on p.id = i.product_id
                 where i.review_id = r.id and p.is_active), '{}'::uuid[]) as rated
from public.order_reviews r
join public.shops s on s.id = r.shop_id
where r.status = 'approved' and s.is_active and s.reviews_on;
revoke all on public.order_reviews_public from public, anon, authenticated;
grant select on public.order_reviews_public to anon, authenticated, service_role;

-- 2. ------------------------------------------------------------------
create or replace function public.review_reply(p_review_id uuid, p_text text)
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
  update public.order_reviews
     set reply = v_text,
         replied_at = case when v_text is null then null else now() end,
         replied_by = case when v_text is null then null else auth.uid() end
   where id = p_review_id;
  return jsonb_build_object('review_id', p_review_id, 'reply', v_text);
end;
$$;

-- 3. ------------------------------------------------------------------
create function public.review_remove_photos(p_review_id uuid)
returns text[]
language plpgsql security definer set search_path = ''
as $$
declare
  r public.order_reviews%rowtype;
begin
  select * into r from public.order_reviews where id = p_review_id for update;
  if r.id is null or not private.is_shop_owner(r.shop_id) then
    raise exception 'Only the shop owner can do this' using errcode = '42501';
  end if;
  if cardinality(r.photos) = 0 then
    return '{}';
  end if;
  update public.order_reviews set photos = '{}' where id = r.id;
  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  values (r.shop_id, r.order_id,
          'Review photos removed (' || cardinality(r.photos) || ')',
          (select auth.uid()), private.actor_label());
  return r.photos;
end;
$$;
revoke all on function public.review_remove_photos(uuid) from public, anon;
grant execute on function public.review_remove_photos(uuid) to authenticated, service_role;
