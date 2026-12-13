-- Free delivery counts what the customer PAYS: the items AFTER the reward (owner test, Loyalty Part 5).
-- Before, place_order decided free delivery on the items before the reward, so a free $18 Kunafa Box alone made
-- delivery free. Now, when a reward brings the items under the free-delivery amount (the area's "free over", else
-- the active list's), the normal delivery fee comes back (Whish items-only orders: into courier_fee, like at
-- checkout). The MINIMUM order still uses the items before the reward (a reward never blocks an order).
-- Same rule in the browser: freeAfterReward (lib/loyalty/reward.ts).

create function private.reward_delivery_back(p_order uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  o        public.orders%rowtype;
  pl       public.delivery_price_lists%rowtype;
  s        public.shops%rowtype;
  v_fee    numeric(10,2);
  v_free   numeric(10,2);
  v_fon    boolean;
  v_fabove numeric(10,2);
  v_mode   text;
begin
  select * into o from public.orders where id = p_order for update;
  if not found or o.method <> 'delivery' or o.table_bill_id is not null then return; end if;
  if o.delivery_fee > 0 or coalesce(o.courier_fee, 0) > 0 then return; end if;   -- delivery wasn't free
  select * into s from public.shops where id = o.shop_id;
  select * into pl from public.delivery_price_lists where id = private.active_list(o.shop_id);
  if found then
    v_mode := pl.mode; v_fon := pl.free_on; v_fabove := pl.free_above;
  else
    v_mode := s.delivery_mode; v_fon := s.free_delivery_on; v_fabove := s.free_delivery_above;
  end if;
  if o.area_id is not null then
    select a.fee, coalesce(a.free_over, case when v_fon then v_fabove end) into v_fee, v_free
      from public.shop_delivery_areas a where a.id = o.area_id;
  else
    v_free := case when v_fon then v_fabove end;
    if v_mode = 'governorate' then
      select f.fee into v_fee from public.delivery_price_fees f where f.list_id = pl.id and f.governorate = o.governorate;
    else
      v_fee := coalesce(pl.fixed_fee, s.delivery_fixed);
    end if;
  end if;
  -- Only when delivery was free BECAUSE of the amount, and the reward took the items under it.
  if v_fee is null or v_fee <= 0 or v_free is null or o.subtotal < v_free or o.subtotal - o.discount >= v_free then return; end if;
  if o.courier_fee is not null then
    update public.orders set courier_fee = v_fee where id = o.id;
  else
    update public.orders set delivery_fee = v_fee where id = o.id;
  end if;
end;
$$;
revoke all on function private.reward_delivery_back(uuid) from public, anon, authenticated;

create or replace function private.apply_order_reward(p_order uuid, p_pick jsonb, p_token text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o        public.orders%rowtype;
  r        public.customer_rewards%rowtype;
  v_acc    uuid;
  v_base   numeric;
  v_line   public.order_items%rowtype;
  v_amount numeric(10,2);
  v_label  text;
begin
  select * into o from public.orders where id = p_order for update;
  if o.table_bill_id is not null then raise exception 'reward_gone' using errcode = 'P0010'; end if;
  v_acc := private.account_of(o.shop_id, p_token);
  if v_acc is null then raise exception 'reward_signin' using errcode = 'P0010'; end if;
  if o.account_id is distinct from v_acc then raise exception 'reward_email' using errcode = 'P0010'; end if;
  v_base := greatest(o.subtotal - o.discount, 0);
  r := private.reward_take(o.shop_id, v_acc, p_pick, o.method, v_base);
  if r.kind = 'free_item' then
    select i.* into v_line from public.order_items i
    where i.order_id = o.id and i.product_id = r.product_id and (r.variant_id is null or i.variant_id = r.variant_id)
    order by private.free_unit(i) desc limit 1;
    if not found then
      raise exception 'reward_item' using errcode = 'P0010', detail = jsonb_build_object('item', r.item_name)::text;
    end if;
    update public.order_items set reward_free = true where id = v_line.id;
  end if;
  v_amount := private.reward_amount_for(r, v_base, case when r.kind = 'free_item' then private.free_unit(v_line) end);
  v_label := private.reward_label(r);
  update public.customer_rewards set state = 'held', order_id = o.id where id = r.id;
  update public.orders
     set discount = discount + v_amount, reward_id = r.id, reward_label = v_label, reward_amount = v_amount
   where id = o.id;
  -- Free delivery counts what the customer pays: the items AFTER the reward.
  perform private.reward_delivery_back(o.id);
  perform private.order_tva_recalc(o.id);
  return jsonb_build_object('label', v_label, 'amount', v_amount, 'kind', r.kind,
                            'free_line', case when r.kind = 'free_item' then v_line.name end,
                            'free_option', case when r.kind = 'free_item' then v_line.option_label end);
end;
$$;

-- place_order_pay v4 (same signature): the reply shows the delivery fee a reward brought back.
create or replace function public.place_order_pay(
  p_payment          text,
  p_shop_slug        text,
  p_customer_name    text,
  p_customer_phone   text,
  p_method           text,
  p_governorate      text,
  p_district         text,
  p_city             text,
  p_neighbourhood    text,
  p_street           text,
  p_details          text,
  p_notes            text,
  p_items            jsonb,
  p_policy_accepted  boolean,
  p_extras           jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r       jsonb;
  o       record;
  v_rew   jsonb;
  v_items jsonb := '[]'::jsonb;
  v_done  boolean := false;
  x       jsonb;
  v_email text := nullif(btrim(coalesce(p_extras ->> 'email', '')), '');
begin
  if coalesce(p_payment, '') not in ('cod', 'whish') then
    raise exception 'Unknown payment method' using errcode = '22023';
  end if;
  if v_email is not null and private.email_clean(v_email) is null then
    raise exception 'email_bad' using errcode = 'P0010';
  end if;
  perform set_config('app.order_payment', p_payment, true);
  r := public.place_order(p_shop_slug, p_customer_name, p_customer_phone, p_method, p_governorate, p_district,
                          p_city, p_neighbourhood, p_street, p_details, p_notes, p_items, p_policy_accepted,
                          coalesce(p_extras, '{}'::jsonb) - 'reward' - 'my_device' - 'email' - 'account_token');
  perform set_config('app.order_payment', '', true);
  if coalesce((r ->> 'ok')::boolean, false) and r ? 'order_id' then
    if v_email is not null then
      perform private.set_order_email((r ->> 'order_id')::uuid, v_email);
      r := r || jsonb_build_object('has_email', true);
    end if;
    -- The reward (checked against the order just placed; a refusal undoes the whole order).
    if jsonb_typeof(p_extras -> 'reward') = 'object' then
      v_rew := private.apply_order_reward((r ->> 'order_id')::uuid, p_extras -> 'reward', p_extras ->> 'account_token');
      for x in select value from jsonb_array_elements(r -> 'items') loop
        if not v_done and v_rew ->> 'free_line' is not null and x ->> 'name' = v_rew ->> 'free_line'
           and (x ->> 'option_label') is not distinct from (v_rew ->> 'free_option') then
          x := x || jsonb_build_object('free', true);
          v_done := true;
        end if;
        v_items := v_items || jsonb_build_array(x);
      end loop;
      r := r || jsonb_build_object('items', v_items, 'reward', jsonb_build_object('label', v_rew ->> 'label', 'amount', (v_rew ->> 'amount')::numeric));
    end if;
    select payment_method, whish_due_at, total, courier_fee, tva_amount, tva_added, delivery_fee into o from public.orders where id = (r ->> 'order_id')::uuid;
    r := r || jsonb_build_object('payment_method', o.payment_method, 'whish_due_at', o.whish_due_at, 'total', o.total);
    -- A reward can bring the delivery fee back (free delivery counts the items after the reward).
    if r ? 'reward' and coalesce((r ->> 'free_delivery')::boolean, false) and (o.delivery_fee > 0 or coalesce(o.courier_fee, 0) > 0) then
      r := r || jsonb_build_object('delivery_fee', o.delivery_fee, 'free_delivery', false);
    end if;
    if r ? 'tva' and jsonb_typeof(r -> 'tva') = 'object' then
      r := jsonb_set(jsonb_set(r, '{tva,amount}', to_jsonb(o.tva_amount)), '{tva,added}', to_jsonb(o.tva_added));
    end if;
    if o.courier_fee is not null then
      r := r || jsonb_build_object('courier_fee', o.courier_fee, 'whish_amount', o.total,
                                   'delivery_fee', o.courier_fee, 'total', o.total + o.courier_fee);
    end if;
  end if;
  return r;
end;
$$;

