-- =====================================================================
-- Step 10.4: shop subdomains + the customer review page
--   1. More reserved shop addresses: a shop's address is now also its
--      subdomain (<slug>.<domain>), so names like mail / cdn / www can
--      never be taken. NOT VALID = existing shops are not re-checked
--      (none use these words); every new or renamed shop is.
--   2. review_order(token): SERVER ONLY (service_role). The review page
--      (<shop>/review/<secret>) reads which items of that ONE order can be
--      reviewed. Wrong token / not paid / reviews off → null. It never
--      returns the customer, the phone or prices. Reviews are saved by the
--      existing server-only submit_review().
-- =====================================================================

alter table public.shops
  add constraint shops_slug_not_reserved_subdomains
  check (slug not in (
    'www', 'app', 'api', 'admin', 'mail', 'cdn', 'static', 'assets', 'img', 'media', 'files',
    'dashboard', 'login', 'auth', 'help', 'support', 'status', 'blog', 'docs', 'dev', 'staging',
    'test', 'beta', 'shop', 'shops', 'store', 'mobile', 'email', 'smtp', 'ftp', 'ns1', 'ns2',
    'review', 'reviews', 'try'
  )) not valid;


create function public.review_order(p_token text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_shop  public.shops%rowtype;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{48}$' then
    return null;
  end if;
  select o.* into v_order
    from public.order_review_tokens t
    join public.orders o on o.id = t.order_id
   where t.token = p_token;
  if not found or v_order.status <> 'paid' then
    return null;
  end if;
  select * into v_shop from public.shops where id = v_order.shop_id;
  if not v_shop.is_active or not v_shop.reviews_on then
    return null;
  end if;

  return jsonb_build_object(
    'shop_id', v_shop.id,
    'shop_slug', v_shop.slug,
    'order_number', v_order.display_number,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'product_id', x.product_id,
               'name', x.name,
               'option_label', x.option_label,
               'photo', x.photo,
               'reviewed', exists (select 1 from public.product_reviews r
                                    where r.order_id = v_order.id and r.product_id = x.product_id))
             order by x.first_line)
        from (
          select oi.product_id, min(oi.name) as name, min(oi.option_label) as option_label,
                 min(oi.photo) as photo, min(oi.id::text) as first_line
            from public.order_items oi
           where oi.order_id = v_order.id and oi.product_id is not null
           group by oi.product_id
        ) x
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.review_order(text) from public, anon, authenticated;
grant execute on function public.review_order(text) to service_role;
