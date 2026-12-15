-- S12-1 #1: phone auto-fill = the latest order WITH an address (street, city or area; blank text doesn't count).
-- Pickup orders, table rounds and orders without an address never fill the form.

create or replace function public.customer_lookup(p_shop uuid, p_phone text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_phone text;
  v_cust  public.customers%rowtype;
begin
  if not private.can(p_shop, 'create_order') then
    raise exception 'Shop not found' using errcode = '42501';
  end if;
  begin
    v_phone := private.normalize_lb_phone(p_phone);
  exception when others then
    return jsonb_build_object('known', false, 'phone_ok', false);
  end;
  select * into v_cust from public.customers c where c.shop_id = p_shop and c.phone = v_phone;
  if not found then
    return jsonb_build_object('known', false, 'phone_ok', true, 'phone', v_phone, 'refused', private.refused_elsewhere(p_shop, v_phone));
  end if;
  return jsonb_build_object(
    'known', exists (select 1 from public.orders o where o.customer_id = v_cust.id and o.table_bill_id is null),
    'phone_ok', true,
    'phone', v_phone,
    'name', v_cust.name,
    'email', (select o.customer_email from public.orders o
              where o.customer_id = v_cust.id and o.customer_email is not null order by o.created_at desc limit 1),
    'orders', (select count(*) from public.orders o where o.customer_id = v_cust.id and o.table_bill_id is null
                 and o.status not in ('cancelled', 'refused') and o.stage is distinct from 'returned'),
    'refused', private.refused_elsewhere(p_shop, v_phone),
    'addresses', coalesce((
      select jsonb_agg(b.x order by b.at desc) from (select a.* from (
        select distinct on (lower(coalesce(o.area_name, '')), lower(coalesce(o.governorate, '')), lower(coalesce(o.district, '')),
                            lower(coalesce(o.city, '')), lower(coalesce(o.street, '')), lower(coalesce(o.building, '')),
                            lower(coalesce(o.floor, '')), lower(coalesce(o.apartment, '')))
               o.created_at as at,
               jsonb_build_object('area_id', o.area_id, 'area_name', o.area_name, 'governorate', o.governorate,
                 'district', o.district, 'city', o.city, 'neighbourhood', o.neighbourhood, 'street', o.street,
                 'details', o.details, 'building', o.building, 'floor', o.floor, 'apartment', o.apartment,
                 'landmark', o.landmark, 'lat', o.lat, 'lng', o.lng, 'at', o.created_at) as x
        from public.orders o
        where o.customer_id = v_cust.id and o.method = 'delivery' and o.table_bill_id is null
          and (nullif(btrim(coalesce(o.street, '')), '') is not null or nullif(btrim(coalesce(o.city, '')), '') is not null or o.area_id is not null)
        order by lower(coalesce(o.area_name, '')), lower(coalesce(o.governorate, '')), lower(coalesce(o.district, '')),
                 lower(coalesce(o.city, '')), lower(coalesce(o.street, '')), lower(coalesce(o.building, '')),
                 lower(coalesce(o.floor, '')), lower(coalesce(o.apartment, '')), o.created_at desc
      ) a order by a.at desc limit 5) b), '[]'::jsonb));
end;
$$;

revoke all on function public.customer_lookup(uuid, text) from public, anon;
grant execute on function public.customer_lookup(uuid, text) to authenticated, service_role;
