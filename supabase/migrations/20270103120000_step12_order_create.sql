-- Step 12 Part 3 = "+ New order" (Live): orders the SHOP enters (delivery or pickup).
--   public.customer_lookup(shop, phone)  members, own shop: what the shop already knows about a phone from ITS OWN
--     orders (website or entered): latest name, latest email, delivery addresses (latest first, max 5), orders,
--     "refused N× elsewhere" (same rule as orders_risk). Unknown phone = known false.
--   public.order_create(shop, order)  members (right create_order; a discount = give_discount, a typed delivery fee =
--     change_delivery_fee): calls place_order in "shop order" mode (a one-time key in app.shop_order), so the SAME
--     address / coverage / fee / stock / price / "Available for" rules apply; the website-only ones (spam limits,
--     opening hours, paused / closed, policy, minimum order, delivery day, gifts, time slots) are skipped.
--     The order starts confirmed (status pending, stage confirmed), source = WhatsApp / Instagram / Phone / Other,
--     optional email (My account; never earns: Part 1), Cash on delivery or Whish (same flow as the website).
-- orders.shop_discount (the shop's own discount; orders.discount = all discounts) + orders.created_by (who typed it).
-- No "new order" email for orders the shop typed. Every DELETE / UPDATE has a WHERE (Supabase pg_safeupdate).

alter table public.orders
  add column shop_discount numeric(10,2) not null default 0 check (shop_discount >= 0),
  add column created_by    uuid;

create or replace function private.sync_order_stage()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_final text := case new.method when 'pickup' then 'picked_up' when 'dine_in' then 'served' else 'delivered' end;
begin
  if tg_op = 'INSERT' then
    -- A table round that goes straight to the kitchen (phone already OK'd) is confirmed.
    -- An order the shop enters starts confirmed (status pending).
    new.stage := case when new.table_bill_id is not null and new.kitchen_state = 'new' then 'confirmed'
                      when new.status = 'pending' then 'confirmed' else 'new' end;
    new.stage_at := now();
    return new;
  end if;

  if new.status is distinct from old.status then
    if new.status in ('cancelled', 'refused') then
      if new.stage is distinct from 'returned' then new.stage := null; end if;
    elsif new.status = 'pending' and old.status = 'unconfirmed' and new.stage = 'new' then
      new.stage := 'confirmed';
    elsif new.status = 'paid' and coalesce(current_setting('app.keep_stage', true), '') <> 'on'
          and new.stage in ('new', 'confirmed', 'preparing', 'ready', 'in_transit', 'out_for_delivery') then
      -- "Mark paid" on an open order = it was handed over and paid.
      new.stage := v_final;
    end if;
  end if;

  if new.kitchen_state is distinct from old.kitchen_state and new.stage is not null then
    if old.kitchen_state = 'held' and new.kitchen_state = 'new' and new.stage = 'new' then
      new.stage := 'confirmed'; -- a table round OK'd by staff
    elsif new.kitchen_state = 'preparing' and new.stage in ('new', 'confirmed', 'ready') then
      new.stage := 'preparing';
    elsif new.kitchen_state = 'ready' and new.stage in ('new', 'confirmed', 'preparing') then
      new.stage := 'ready';
    elsif new.kitchen_state = 'done' and new.method = 'dine_in' and new.stage in ('confirmed', 'preparing', 'ready') then
      new.stage := 'served'; -- a dine-in dish done in the kitchen = at the table
    end if;
  end if;

  -- Past "ready": off the kitchen screen.
  if new.stage in ('in_transit', 'out_for_delivery', 'delivered', 'picked_up', 'served', 'returned')
     and new.kitchen_state in ('new', 'preparing', 'ready') then
    new.kitchen_state := 'done';
  end if;

  if new.stage is distinct from old.stage then
    new.stage_at := now();
  end if;
  return new;
end;
$$;

create or replace function private.enqueue_order_created()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_settings public.shop_notification_settings%rowtype;
begin
  -- Table rounds and orders the shop typed itself: no "new order" email.
  if new.table_bill_id is not null or not private.online_order(new) then
    return new;
  end if;

  select * into v_settings
  from public.shop_notification_settings s
  where s.shop_id = new.shop_id;

  if not found then
    return new;
  end if;

  if v_settings.email_enabled then
    insert into public.notification_outbox (shop_id, order_id, event_type, channel, recipient)
    select new.shop_id, new.id, 'order.created', 'email', x.email
    from (
      select distinct lower(trim(e)) as email
      from unnest(v_settings.order_emails) as e
    ) as x
    where x.email <> ''
    on conflict do nothing;
  end if;

  if v_settings.push_enabled then
    -- one row per device of a CURRENT member of this shop
    insert into public.notification_outbox (shop_id, order_id, event_type, channel, recipient)
    select new.shop_id, new.id, 'order.created', 'push', t.id::text
    from public.device_push_tokens t
    join public.shop_members m
      on m.user_id = t.user_id and m.shop_id = t.shop_id
    where t.shop_id = new.shop_id
    on conflict do nothing;
  end if;

  return new;
end;
$$;

create or replace function public.place_order(
  p_shop_slug        text,
  p_customer_name    text,
  p_customer_phone   text,
  p_method           text,      -- 'pickup' | 'delivery' | 'dine_in'
  p_governorate      text,
  p_district         text,
  p_city             text,
  p_neighbourhood    text,
  p_street           text,
  p_details          text,
  p_notes            text,
  p_items            jsonb,     -- [{"product_id", "variant_id", "quantity", "expected_price",
                                --   "choices": {"addons": [{"group_id", "option_id"}], "removals": ["Onions"],
                                --               "note": "…", "deal": [{"step_id", "product_id"}]}}]
  p_policy_accepted  boolean,
  p_extras           jsonb default '{}'::jsonb   -- {gift_wrap, gift_message, day, landmark, language,
                                                  --  slot: {day, time} | null, table, table_token,
                                                  --  area_id, building, floor, apartment, lat, lng,
                                                  --  table_code, device, bill_id  (a round from a table)}
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c_max_qty_per_item     constant integer := 99;
  c_max_entries          constant integer := 30;
  c_max_shop_per_hour    constant integer := 25;
  c_max_unconfirmed      constant integer := 3;
  c_max_phone_per_24h    constant integer := 6;
  c_uuid                 constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

  v_shop        public.shops%rowtype;
  v_plist       uuid;
  v_pl          public.delivery_price_lists%rowtype;
  v_rs          public.shop_restaurant_settings%rowtype;
  v_rest        boolean := false;   -- Restaurant mode on
  v_hours_rule  boolean := false;   -- orders only while open
  v_timing      boolean := false;   -- ASAP / time slots instead of "delivery day"
  v_can_later   boolean := false;
  v_open        boolean := true;
  v_slot        jsonb;
  v_time        time;
  v_at          timestamptz := now();   -- when the food is wanted (checks item hours / sold out)
  v_lead        integer;
  v_table       text;
  v_area_on     boolean := false;   -- delivery to one of the shop's own areas
  v_area_id     uuid;
  v_area_name   text;
  v_area_fee    numeric(10,2);
  v_area_min    numeric(10,2);
  v_area_free   numeric(10,2);
  v_area_extra  smallint;
  v_building    text;
  v_floor       text;
  v_apartment   text;
  v_lat         numeric;
  v_lng         numeric;
  v_min         numeric(10,2);
  v_extras      jsonb := coalesce(p_extras, '{}'::jsonb);
  v_gift_wrap   boolean := false;
  v_gift_msg    text;
  v_gift_fee    numeric(10,2) := 0;
  v_fees        jsonb := '[]'::jsonb;
  v_day         date;
  v_today       date := (now() at time zone 'Asia/Beirut')::date;
  v_hour        integer := extract(hour from now() at time zone 'Asia/Beirut')::integer;
  v_landmark    text;
  v_lang        text;
  v_day_word    text;
  v_name        text;
  v_phone       text;
  v_method      text := lower(trim(coalesce(p_method, '')));
  v_gov         text;
  v_district    text;
  v_city        text;
  v_neigh       text;
  v_street      text;
  v_details     text;
  v_notes       text;
  v_gov_fee     numeric(10,2);
  v_item        record;
  v_product     public.products%rowtype;
  v_variant     public.product_variants%rowtype;
  v_option      text;
  v_available   integer;
  v_list        numeric(10,2);
  v_unit        numeric(10,2);
  v_photo       text;
  v_base        jsonb := '{}'::jsonb;   -- "product:variant" → name, prices, photo… (checked once)
  v_b           jsonb;
  v_e           record;                 -- one cart line (with its index)
  v_c           jsonb;                  -- its choices
  v_iname       text;
  v_extra       numeric(10,2);
  v_extra_cost  numeric(10,2);
  v_has_cost    boolean;
  v_addons      jsonb;
  v_removals    jsonb;
  v_note        text;
  v_dealsnap    jsonb;
  v_g           record;
  v_pick        record;
  v_step        record;
  v_di          record;
  v_p2          public.products%rowtype;
  v_cnt         integer;
  v_lines       jsonb := '[]'::jsonb;
  v_problems    jsonb := '[]'::jsonb;
  v_messages    text[] := '{}';
  v_changes     jsonb := '[]'::jsonb;
  v_change_msgs text[] := '{}';
  v_subtotal    numeric(10,2) := 0;
  v_pieces      integer := 0;
  v_fee         numeric(10,2) := 0;
  v_free        boolean := false;
  v_customer_id uuid;
  v_order       public.orders%rowtype;
  v_line        jsonb;
  v_receipt     jsonb := '[]'::jsonb;
  v_tva_on      boolean := false;   -- TVA (shops.tva_*), worked out per line
  v_line_tva    numeric(10,2);
  v_tva_items   numeric(10,2) := 0; -- TVA on the item lines only
  v_tva         numeric(10,2) := 0; -- all TVA (lines + delivery + extra fees)
  v_tva_added   numeric(10,2) := 0; -- added on top of the prices (0 when included)
  v_tmode       boolean := false;   -- a round from a table (QR link) or added by staff
  v_staff       boolean := false;   -- staff adding items (table_add_items)
  v_tbl         public.shop_tables%rowtype;
  v_bill        public.table_bills%rowtype;
  v_dev         text;               -- the device's HASH (never returned)
  v_dev_row     public.table_bill_devices%rowtype;
  v_held        boolean := false;   -- waits for a staff OK
  v_round       integer;
  v_guest       text;
  v_pr          jsonb;   -- private.price_lines result
  v_shop_mode   boolean := false;   -- an order the SHOP enters (order_create only)
  v_src         text := 'website';
  v_disc        numeric(10,2) := 0;
begin
  -- ---- 1. Shop ---------------------------------------------------------
  select * into v_shop
  from public.shops s
  where s.slug = lower(trim(p_shop_slug)) and s.is_active;
  if not found then
    raise exception 'Shop not found';
  end if;
  -- Delivery prices = the ACTIVE price list (own drivers, or the Main company's).
  v_plist := private.active_list(v_shop.id);
  select * into v_pl from public.delivery_price_lists where id = v_plist;
  if found then
    v_shop.delivery_mode := v_pl.mode;
    v_shop.delivery_fixed := v_pl.fixed_fee;
    v_shop.free_delivery_on := v_pl.free_on;
    v_shop.free_delivery_above := v_pl.free_above;
  end if;

  select * into v_rs from public.shop_restaurant_settings r where r.shop_id = v_shop.id;
  v_rest := found and v_rs.restaurant_on;

  -- ---- 1-. An order the shop enters ("+ New order"): ONLY from order_create (it sets app.shop_order to a
  --          one-time key and passes it in p_extras). Skips the website-only rules (spam limits, opening hours,
  --          paused / closed, policy, minimum order, delivery day, gifts, time slots); keeps stock, prices,
  --          "Available for", address + delivery coverage. Starts confirmed (pending).
  v_shop_mode := jsonb_typeof(p_extras) = 'object' and coalesce(p_extras ->> 'shop_order', '') <> ''
                 and coalesce(current_setting('app.shop_order', true), '') = p_extras ->> 'shop_order';
  if v_shop_mode then
    v_src := p_extras ->> 'source';
    if v_src is null or v_src in ('website', 'table') then raise exception 'Invalid order source'; end if;
    if v_method not in ('delivery', 'pickup') then raise exception 'Please choose pickup or delivery'; end if;
    v_extras := v_extras - 'table_code' - 'table' - 'bill_id' - 'device' - 'staff_table' - 'slot' - 'day'
                         - 'gift_wrap' - 'gift_message';
    if jsonb_typeof(v_extras -> 'discount') = 'number' then v_disc := round((v_extras ->> 'discount')::numeric, 2); end if;
  end if;

  -- ---- 1a. A round from a table (QR link), or staff adding items ----------
  if not v_shop_mode and jsonb_typeof(p_extras) = 'object' and nullif(trim(coalesce(p_extras ->> 'table_code', '')), '') is not null then
    v_tmode  := true;
    v_method := 'dine_in';
    -- Staff path: only from table_add_items (it sets app.staff_round).
    v_staff := coalesce(v_extras ->> 'staff_table', '') <> ''
               and coalesce(current_setting('app.staff_round', true), '') = v_extras ->> 'staff_table';
    select * into v_tbl from public.shop_tables t
    where t.shop_id = v_shop.id and t.code = trim(v_extras ->> 'table_code') and (t.visible or v_staff);
    if not found or not (v_rest and v_rs.dine_in_on) then
      perform private.refuse_order('table_code_invalid');
    end if;
    -- Not at a table: gifts, delivery day, time slots, a typed table.
    v_extras := v_extras - 'slot' - 'day' - 'gift_wrap' - 'gift_message' - 'landmark' - 'table';

    if not v_staff then
      perform private.expire_held_rounds(v_shop.id);
      if v_rs.table_ordering_paused then
        perform private.refuse_order('table_paused');
      end if;
      v_dev := private.device_hash(v_extras ->> 'device');
      if v_dev is null then
        perform private.refuse_order('table_session_ended');
      end if;
      if exists (select 1 from public.blocked_devices bd
                 where bd.shop_id = v_shop.id and bd.device_hash = v_dev and bd.unblocked_at is null) then
        perform private.refuse_order('device_blocked');
      end if;
      if coalesce(v_extras ->> 'bill_id', '') <> '' then
        -- This session already sent a round: ONLY that bill, while it is
        -- open, for this device, not idle. (The bill may have moved table.)
        if (v_extras ->> 'bill_id') !~* c_uuid then
          perform private.refuse_order('table_session_ended');
        end if;
        select * into v_bill from public.table_bills b
        where b.id = private.live_bill((v_extras ->> 'bill_id')::uuid) and b.shop_id = v_shop.id and b.status = 'open';
        if v_bill.id is not null then
          select * into v_dev_row from public.table_bill_devices d where d.bill_id = v_bill.id and d.device_hash = v_dev;
        end if;
        if v_bill.id is null or v_dev_row.id is null
           or v_dev_row.last_seen_at < now() - make_interval(hours => v_rs.table_idle_hours) then
          perform private.refuse_order('table_session_ended');
        end if;
        select * into v_tbl from public.shop_tables t where t.id = v_bill.table_id;
      end if;
    end if;

    -- One table at a time (the first round opens the bill).
    perform pg_advisory_xact_lock(hashtextextended('table:' || v_tbl.id::text, 0));
    select * into v_bill from public.table_bills b where b.table_id = v_tbl.id and b.status = 'open' for update;
    if v_bill.id is not null and v_dev is not null then
      select * into v_dev_row from public.table_bill_devices d where d.bill_id = v_bill.id and d.device_hash = v_dev;
    end if;

    if not v_staff then
      -- The first round from each phone waits for a staff OK.
      v_held := v_rs.table_ok_first and v_dev_row.status is distinct from 'approved';
      if v_held then
        if exists (select 1 from public.orders o
                   where o.shop_id = v_shop.id and o.device_hash = v_dev
                     and o.kitchen_state = 'held' and o.status = 'unconfirmed') then
          perform private.refuse_order('table_waiting_limit', jsonb_build_object('max', 1));
        end if;
        if (select count(*) from public.orders o join public.table_bills b on b.id = o.table_bill_id
            where b.table_id = v_tbl.id and o.kitchen_state = 'held' and o.status = 'unconfirmed') >= 2 then
          perform private.refuse_order('table_waiting_limit', jsonb_build_object('max', 2));
        end if;
      end if;
      -- Rounds per table per 10 minutes (customer rounds).
      if (select count(*) from public.orders o join public.table_bills b on b.id = o.table_bill_id
          where b.table_id = v_tbl.id and o.device_hash is not null
            and o.created_at > now() - interval '10 minutes') >= v_rs.table_rounds_max then
        perform private.refuse_order('table_rounds_limit', jsonb_build_object('max', v_rs.table_rounds_max));
      end if;
    end if;
  end if;

  -- Paused (Restaurant quick control) or closed by the owner (holiday).
  if not v_shop.accepting_orders and not v_staff and not v_shop_mode then
    if v_shop.orders_paused_at is not null then
      perform private.refuse_order('paused');
    end if;
    raise exception '%', coalesce(nullif(trim(coalesce(v_shop.closed_message, '')), ''),
                                  v_shop.name || ' is not taking orders right now. Please check back soon.');
  end if;

  -- ---- 2. Customer -----------------------------------------------------
  v_name := trim(coalesce(p_customer_name, ''));
  if v_tmode then
    -- At a table: first name and phone are optional.
    if char_length(v_name) > 40 then
      raise exception 'Name is too long (max 40 characters)';
    end if;
    if private.has_html_tag(v_name) then
      raise exception 'Please enter your name';
    end if;
    v_guest := nullif(v_name, '');
    if trim(coalesce(p_customer_phone, '')) <> '' then
      v_phone := private.normalize_lb_phone(p_customer_phone);  -- mobile only, raises if invalid
      if v_name = '' then
        v_name := 'Table ' || v_tbl.name;
      end if;
    end if;
  else
    if v_name = '' then
      raise exception 'Please enter your name';
    end if;
    if char_length(v_name) > 100 then
      raise exception 'Name is too long (max 100 characters)';
    end if;

    v_phone := private.normalize_lb_phone(p_customer_phone);  -- mobile only, raises if invalid
  end if;

  v_notes := nullif(trim(coalesce(p_notes, '')), '');
  if char_length(coalesce(v_notes, '')) > 2000 then
    raise exception 'Notes are too long (max 2000 characters)';
  end if;

  if jsonb_typeof(v_extras) <> 'object' then
    raise exception 'Invalid order options';
  end if;

  -- The customer's language (area names, item names are saved in it).
  v_lang := coalesce(v_extras ->> 'language', '');
  if not (v_lang = any (v_shop.languages)) then
    v_lang := v_shop.default_language;
  end if;
  v_tva_on := v_shop.tva_on;

  -- ---- 3. Pickup, delivery or dine-in + address ----------------------------
  if v_method not in ('pickup', 'delivery', 'dine_in') then
    raise exception 'Please choose pickup or delivery';
  end if;

  if v_method = 'dine_in' and v_tmode then
    v_table := v_tbl.name;   -- from the table link (locked)
  elsif v_method = 'dine_in' then
    if not (v_rest and v_rs.dine_in_on) then
      perform private.refuse_order('dine_in_off');
    end if;
    -- Dine-in comes from a table link (QR, step 10b+: table_token). Until
    -- then only with "Allow dine-in without a table QR".
    if not v_rs.dine_in_no_qr then
      perform private.refuse_order('dine_in_qr');
    end if;
    -- Table "A–Z, 0–9", 1–20 characters. No address, no delivery fee.
    v_table := upper(trim(coalesce(v_extras ->> 'table', '')));
    if v_table !~ '^[A-Z0-9]{1,20}$' then
      perform private.refuse_order('table_number');
    end if;
  end if;

  -- Pickup only when the shop offers it (shops.pickup_on, off by default).
  if v_method = 'pickup' and not v_shop.pickup_on and not v_shop_mode then
    raise exception '% does not offer pickup. Please choose delivery.', v_shop.name;
  end if;

  if v_method = 'delivery' then
    if not v_shop.delivery_on then
      if v_shop.pickup_on then
        raise exception '% does not deliver at the moment. Please choose pickup.', v_shop.name;
      else
        raise exception '% is not taking delivery orders at the moment.', v_shop.name;
      end if;
    end if;

    if v_shop.delivery_mode = 'areas' then
      -- One of the shop's OWN shown areas; its fee / minimum / free over apply.
      if coalesce(v_extras ->> 'area_id', '') !~* c_uuid then
        perform private.refuse_order('area_choose');
      end if;
      select a.id, private.text_in(a.name, v_lang), a.fee, a.min_order, a.free_over, a.extra_minutes
        into v_area_id, v_area_name, v_area_fee, v_area_min, v_area_free, v_area_extra
      from public.shop_delivery_areas a
      where a.id = (v_extras ->> 'area_id')::uuid and a.shop_id = v_shop.id and a.list_id = v_plist and a.visible;
      if v_area_id is null then
        perform private.refuse_order('area_invalid');
      end if;
      v_area_on := true;
    else
      select g.name into v_gov
      from public.lebanon_governorates g
      where lower(g.name) = lower(trim(coalesce(p_governorate, '')));
      if v_gov is null then
        raise exception 'Please choose your governorate';
      end if;

      select d.name into v_district
      from public.lebanon_districts d
      where d.governorate = v_gov and lower(d.name) = lower(trim(coalesce(p_district, '')));
      if v_district is null then
        raise exception 'Please choose a district in %', v_gov;
      end if;
    end if;

    v_city    := nullif(trim(coalesce(p_city, '')), '');
    v_street  := nullif(trim(coalesce(p_street, '')), '');
    v_neigh   := nullif(trim(coalesce(p_neighbourhood, '')), '');
    v_details := nullif(trim(coalesce(p_details, '')), '');
    if v_city is null and not v_area_on then
      raise exception 'Please enter your city or town';
    end if;
    v_building  := nullif(trim(coalesce(v_extras ->> 'building', '')), '');
    v_floor     := nullif(trim(coalesce(v_extras ->> 'floor', '')), '');
    v_apartment := nullif(trim(coalesce(v_extras ->> 'apartment', '')), '');
    if char_length(coalesce(v_building, '')) > 60 or char_length(coalesce(v_floor, '')) > 30
       or char_length(coalesce(v_apartment, '')) > 30 then
      raise exception 'Some of the address is too long';
    end if;
    -- Optional map pin: both numbers, inside Lebanon.
    if jsonb_typeof(v_extras -> 'lat') = 'number' or jsonb_typeof(v_extras -> 'lng') = 'number' then
      if jsonb_typeof(v_extras -> 'lat') is distinct from 'number' or jsonb_typeof(v_extras -> 'lng') is distinct from 'number' then
        perform private.refuse_order('location_invalid');
      end if;
      v_lat := round((v_extras ->> 'lat')::numeric, 5);
      v_lng := round((v_extras ->> 'lng')::numeric, 5);
      if v_lat not between 33.0 and 34.75 or v_lng not between 35.0 and 36.7 then
        perform private.refuse_order('location_invalid');
      end if;
    end if;
    if v_street is null then
      raise exception 'Please enter your street';
    end if;
    if char_length(v_city) > 100 or char_length(v_street) > 200
       or char_length(coalesce(v_neigh, '')) > 100 or char_length(coalesce(v_details, '')) > 500 then
      raise exception 'Some of the address is too long';
    end if;

    if v_shop.delivery_mode = 'governorate' then
      select f.fee into v_gov_fee
      from public.delivery_price_fees f
      where f.list_id = v_plist and f.governorate = v_gov;
      if v_gov_fee is null then
        if v_shop.pickup_on then
          raise exception 'Sorry, % does not deliver to % yet. Please choose pickup or another address.', v_shop.name, v_gov;
        else
          raise exception 'Sorry, % does not deliver to % yet. Please choose another address.', v_shop.name, v_gov;
        end if;
      end if;
    end if;
  end if;

  -- ---- 4. Policy -------------------------------------------------------
  if v_shop.policy_on and not v_tmode and not v_shop_mode and not coalesce(p_policy_accepted, false) then
    raise exception 'Please accept the shop''s policy to place your order';
  end if;

  -- ---- 4a. When: open now / order for later (Restaurant mode) -------------
  v_hours_rule := v_rest and v_rs.hours_ordering_on and v_shop.hours is not null and not v_staff and not v_shop_mode;
  v_timing     := v_rest and (v_rs.later_on or v_hours_rule);
  v_can_later  := not v_tmode and not v_shop_mode and v_rest and v_shop.hours is not null
                  and (v_rs.later_on or (v_hours_rule and v_rs.closed_mode = 'later'));
  if v_hours_rule then
    v_open := coalesce(private.is_open_at(v_shop.hours, now()), true);
  end if;
  -- "While closed: no ordering".
  if not v_open and v_rs.closed_mode = 'none' then
    perform private.refuse_order('closed_now', jsonb_build_object('opens', private.next_opening(v_shop.hours, now()), 'later', false));
  end if;

  v_slot := v_extras -> 'slot';
  if v_slot is not null and jsonb_typeof(v_slot) <> 'null' then
    if not v_can_later then
      perform private.refuse_order('no_later');
    end if;
    if jsonb_typeof(v_slot) <> 'object'
       or coalesce(v_slot ->> 'day', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or coalesce(v_slot ->> 'time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      perform private.refuse_order('slot_invalid');
    end if;
    begin
      v_day  := (v_slot ->> 'day')::date;
      v_time := (v_slot ->> 'time')::time;
    exception when others then
      perform private.refuse_order('slot_invalid');
    end;
    v_at := (v_day + v_time) at time zone 'Asia/Beirut';
    -- A real slot of the shop, far enough ahead (prep + busy), within the days allowed.
    v_lead := coalesce(v_rs.prep_min, 15) + case when v_rs.busy_until > now() then v_rs.busy_minutes else 0 end;
    if not exists (select 1 from private.order_slots(v_shop.hours, v_rs.slot_minutes,
                                                     now() + make_interval(mins => v_lead), v_shop.day_max_ahead) s
                   where s = v_at) then
      perform private.refuse_order('slot_invalid');
    end if;
  elsif not v_open then
    -- Closed and no time chosen.
    perform private.refuse_order('closed_now', jsonb_build_object('opens', private.next_opening(v_shop.hours, now()), 'later', v_can_later));
  end if;

  -- ---- 4b. Gift options, delivery / pickup day, landmark, language ------
  if jsonb_typeof(v_extras -> 'gift_wrap') = 'boolean' and (v_extras ->> 'gift_wrap')::boolean then
    if not v_shop.gift_wrap_on then
      raise exception '% doesn''t offer gift wrap.', v_shop.name;
    end if;
    v_gift_wrap := true;
    v_gift_fee  := v_shop.gift_wrap_price;
    if v_gift_fee > 0 then
      v_fees := jsonb_build_array(jsonb_build_object(
        'label',  coalesce(nullif(trim(v_shop.gift_wrap_label ->> v_shop.default_language), ''),
                           nullif(trim(v_shop.gift_wrap_label ->> 'en'), ''), 'Gift wrap'),
        'amount', v_gift_fee));
    end if;
  end if;

  v_gift_msg := nullif(trim(coalesce(v_extras ->> 'gift_message', '')), '');
  if v_gift_msg is not null then
    if not v_shop.gift_message_on then
      raise exception '% doesn''t offer gift messages.', v_shop.name;
    end if;
    if char_length(v_gift_msg) > 140 then
      raise exception 'The gift message is too long (max 140 characters)';
    end if;
  end if;

  -- Restaurant timing (ASAP / slot) replaces the "delivery day" choice.
  if v_shop.day_choice_on and not v_timing and not v_tmode and not v_shop_mode then
    v_day_word := case when v_method = 'pickup' then 'pickup' else 'delivery' end;
    if coalesce(v_extras ->> 'day', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'Please choose a % day', v_day_word;
    end if;
    begin
      v_day := (v_extras ->> 'day')::date;
    exception when others then
      raise exception 'Please choose a % day', v_day_word;
    end;
    if v_day < v_today or v_day > v_today + v_shop.day_max_ahead then
      raise exception 'Please choose a % day between today and the next % days', v_day_word, v_shop.day_max_ahead;
    end if;
    if v_day = v_today and (v_shop.day_today_until is null or v_hour >= v_shop.day_today_until) then
      raise exception 'Same-day % is not available anymore today. Please choose another day.', v_day_word;
    end if;
  end if;

  if v_shop.landmark_on and v_method = 'delivery' then
    v_landmark := nullif(trim(coalesce(v_extras ->> 'landmark', '')), '');
    if char_length(v_landmark) > 120 then
      raise exception 'The landmark is too long (max 120 characters)';
    end if;
  end if;

  -- ---- 5. Cart shape (private.cart_shape_check, shared with orders the shop enters)
  perform private.cart_shape_check(p_items);

  -- ---- 6. Spam limits (per shop; table rounds have their own above) -----
  if not v_tmode and not v_shop_mode then
  perform pg_advisory_xact_lock(hashtextextended('place_order:' || v_shop.id::text || ':' || v_phone, 0));

  if (select count(*) from public.orders o
      where o.shop_id = v_shop.id and o.source = 'website' and o.table_bill_id is null
        and o.created_at > now() - interval '1 hour') >= c_max_shop_per_hour then
    raise exception 'This shop is receiving a lot of orders right now. Please try again in a little while or message the shop on WhatsApp.';
  end if;

  if (select count(*) from public.orders o
      join public.customers c on c.id = o.customer_id
      where o.shop_id = v_shop.id and c.phone = v_phone and o.status = 'unconfirmed') >= c_max_unconfirmed then
    raise exception 'You already have % orders waiting for confirmation from this shop. Please wait for the shop to contact you, or message them on WhatsApp.', c_max_unconfirmed;
  end if;

  if (select count(*) from public.orders o
      join public.customers c on c.id = o.customer_id
      where o.shop_id = v_shop.id and c.phone = v_phone
        and o.created_at > now() - interval '24 hours') >= c_max_phone_per_24h then
    raise exception 'You have reached the limit of % orders in 24 hours for this shop. Please message the shop on WhatsApp.', c_max_phone_per_24h;
  end if;
  end if;

  -- ---- 7. Each line: exists, stock, price, picks, snapshot, TVA (private.price_lines,
  --         the SAME rules for orders the shop enters) ---------------------------
  v_pr := private.price_lines(v_shop, v_rs, v_rest, v_method, v_at, v_lang, p_items,
                              case when v_shop_mode then null else v_shop.max_pieces end);
  v_lines       := v_pr -> 'lines';
  v_problems    := v_pr -> 'problems';
  v_changes     := v_pr -> 'changes';
  v_messages    := array(select jsonb_array_elements_text(v_pr -> 'messages'));
  v_change_msgs := array(select jsonb_array_elements_text(v_pr -> 'change_msgs'));
  v_subtotal    := (v_pr ->> 'subtotal')::numeric;
  v_tva_items   := (v_pr ->> 'tva_items')::numeric;

  if jsonb_array_length(v_problems) > 0 or jsonb_array_length(v_changes) > 0 then
    return jsonb_build_object(
      'ok',             false,
      'error',          case when jsonb_array_length(v_problems) > 0 then 'stock' else 'prices' end,
      'message',        array_to_string(v_messages || v_change_msgs, '. ') || '.',
      'stock_problems', v_problems,
      'price_changes',  v_changes
    );
  end if;

  -- Minimum order (subtotal, before delivery): the HIGHER of the shop's
  -- and the delivery area's.
  v_min := greatest(v_shop.min_order_amount, case when v_area_on then v_area_min end);
  if v_min is not null and v_subtotal < v_min and not v_tmode and not v_shop_mode then
    raise exception 'Minimum order is $%. Please add a little more to your cart.',
      case when v_min = trunc(v_min) then to_char(v_min, 'FM999999990') else to_char(v_min, 'FM999999990.00') end;
  end if;

  -- ---- 8. Delivery fee (decided here, never by the browser) --------------
  if v_method = 'delivery' and v_area_on then
    -- The area's fee. Free delivery: the area's "free over" wins; without
    -- one, the shop's setting applies.
    v_fee := v_area_fee;
    if (v_area_free is not null and v_subtotal >= v_area_free)
       or (v_area_free is null and v_shop.free_delivery_on and v_subtotal >= v_shop.free_delivery_above) then
      v_fee  := 0;
      v_free := true;
    end if;
  elsif v_method = 'delivery' then
    v_fee := case when v_shop.delivery_mode = 'governorate' then v_gov_fee else v_shop.delivery_fixed end;
    if v_shop.free_delivery_on and v_subtotal >= v_shop.free_delivery_above then
      v_fee  := 0;
      v_free := true;
    end if;
  end if;

  -- The shop typed its own delivery fee (order_create checks the right).
  if v_shop_mode and v_method = 'delivery' and jsonb_typeof(v_extras -> 'delivery_fee') = 'number' then
    v_fee := round((v_extras ->> 'delivery_fee')::numeric, 2);
    if v_fee < 0 or v_fee > 1000 then raise exception 'Invalid delivery fee'; end if;
    v_free := v_fee = 0;
  end if;
  -- The shop's discount: 0 … the items.
  if v_disc < 0 or v_disc > v_subtotal then raise exception 'The discount can''t be more than the items'; end if;

  -- ---- 8a. TVA: lines + delivery fee (if the shop says so) + extra fees
  --          (gift wrap). Included in the prices, or added on top.
  if v_tva_on then
    v_tva := v_tva_items
             + case when v_shop.tva_on_delivery then private.tva_part(v_fee, v_shop.tva_rate, v_shop.tva_included) else 0 end
             + private.tva_part(v_gift_fee, v_shop.tva_rate, v_shop.tva_included);
    v_tva_added := case when v_shop.tva_included then 0 else v_tva end;
  end if;

  -- ---- 8b. Time slot not full (counted under a lock, so two customers
  --          can't take the last place at the same moment) ------------------
  if v_time is not null and v_rs.slot_max_orders is not null then
    perform pg_advisory_xact_lock(hashtextextended('order_slot:' || v_shop.id::text || ':' || v_day::text || ' ' || v_time::text, 0));
    if (select count(*) from public.orders o
        where o.shop_id = v_shop.id and o.fulfil_date = v_day and o.fulfil_time = v_time
          and o.status not in ('cancelled', 'refused')) >= v_rs.slot_max_orders then
      perform private.refuse_order('slot_full');
    end if;
  end if;

  -- ---- 9. Customer (one per phone per shop; existing name kept). At a
  --         table only when a phone was given. --------------------------------
  if v_phone is not null then
  insert into public.customers (shop_id, name, phone, area, address)
  values (v_shop.id, v_name, v_phone, coalesce(v_area_name, v_city, v_district),
          nullif(left(concat_ws(', ', v_street, v_building, v_neigh, v_details), 500), ''))
  on conflict (shop_id, phone) do update
    set name    = case when v_shop_mode then excluded.name else public.customers.name end,
        area    = coalesce(excluded.area, public.customers.area),
        address = coalesce(excluded.address, public.customers.address)
  returning id into v_customer_id;
  end if;

  -- ---- 9a. Table: the bill (the first round opens it), the device, the round
  if v_tmode then
    if v_bill.id is null then
      v_bill := private.open_bill(v_shop.id, v_tbl.id,
                                  case when v_tva_on then v_shop.tva_rate end, case when v_tva_on then v_shop.tva_included end);
    end if;
    if v_dev is not null then
      insert into public.table_bill_devices (shop_id, bill_id, device_hash, status, approved_at)
      values (v_shop.id, v_bill.id, v_dev, case when v_held then 'waiting' else 'approved' end, case when v_held then null else now() end)
      on conflict (bill_id, device_hash) do update set last_seen_at = now();
    end if;
    v_round := coalesce((select max(o.round_no) from public.orders o where o.table_bill_id = v_bill.id), 0) + 1;
  end if;

  -- ---- 10. Order -----------------------------------------------------------
  insert into public.orders (
    shop_id, customer_id, source, status, method,
    governorate, district, city, neighbourhood, street, details, notes,
    subtotal, discount, delivery_fee, total, payment_method, policy_accepted_at,
    extra_fees, gift_wrap, gift_message, fulfil_date, landmark, customer_language,
    table_number, fulfil_time, kitchen_state,
    area_id, area_name, area_extra_minutes, building, floor, apartment, lat, lng,
    tva_rate, tva_included, tva_on_delivery, tva_amount, tva_items, tva_added, tva_number,
    table_bill_id, round_no, device_hash, guest_name
  )
  values (
    v_shop.id, v_customer_id, v_src, case when v_shop_mode then 'pending' else 'unconfirmed' end, v_method,
    v_gov, v_district, v_city, v_neigh, v_street, v_details, v_notes,
    v_subtotal, v_disc, v_fee, v_subtotal - v_disc + v_fee + v_gift_fee + v_tva_added, 'cod',
    case when v_shop.policy_on and not v_tmode then now() end,
    v_fees, v_gift_wrap, v_gift_msg, v_day, v_landmark, v_lang,
    v_table, v_time, case when v_held then 'held' when v_rest then 'new' end,
    v_area_id, v_area_name, case when v_area_on then v_area_extra end, v_building, v_floor, v_apartment, v_lat, v_lng,
    case when v_tva_on then v_shop.tva_rate end, case when v_tva_on then v_shop.tva_included end,
    case when v_tva_on then v_shop.tva_on_delivery end, v_tva, v_tva_items, v_tva_added,
    case when v_tva_on then nullif(trim(coalesce(v_shop.tva_number, '')), '') end,
    v_bill.id, v_round, v_dev, v_guest
  )
  returning * into v_order;

  -- ---- 11. Lines + hold the stock ----------------------------------------
  perform set_config('app.stock_reason', 'order_placed', true);
  perform set_config('app.stock_order_id', v_order.id::text, true);

  for v_line in select value from jsonb_array_elements(v_lines) loop
    insert into public.order_items (
      shop_id, order_id, product_id, variant_id, name, code, option_label,
      list_price, unit_price, quantity, photo,
      addons, removals, kitchen_note, deal_choices, extras_cost, tva_amount, tva_exempt
    )
    values (
      v_shop.id, v_order.id,
      (v_line ->> 'product_id')::uuid, (v_line ->> 'variant_id')::uuid,
      v_line ->> 'name', v_line ->> 'code', v_line ->> 'option_label',
      (v_line ->> 'list_price')::numeric, (v_line ->> 'unit_price')::numeric,
      (v_line ->> 'quantity')::integer, v_line ->> 'photo',
      nullif(v_line -> 'addons', 'null'::jsonb), nullif(v_line -> 'removals', 'null'::jsonb),
      v_line ->> 'note', nullif(v_line -> 'deal', 'null'::jsonb), (v_line ->> 'extras_cost')::numeric,
      (v_line ->> 'tva')::numeric, (v_line ->> 'tva_exempt')::boolean
    );

    if (v_line ->> 'tracked')::boolean then
      if v_line ->> 'variant_id' is not null then
        update public.product_variants pv
           set stock = pv.stock - (v_line ->> 'quantity')::integer
         where pv.id = (v_line ->> 'variant_id')::uuid;
      else
        update public.products p
           set stock = p.stock - (v_line ->> 'quantity')::integer
         where p.id = (v_line ->> 'product_id')::uuid;
      end if;
    end if;

    v_receipt := v_receipt || jsonb_build_array(jsonb_build_object(
      'name',         v_line ->> 'name',
      'option_label', v_line ->> 'option_label',
      'quantity',     (v_line ->> 'quantity')::integer,
      'list_price',   (v_line ->> 'list_price')::numeric,
      'unit_price',   (v_line ->> 'unit_price')::numeric,
      'line_total',   (v_line ->> 'unit_price')::numeric * (v_line ->> 'quantity')::integer,
      'addons',       (select jsonb_agg(a ->> 'name') from jsonb_array_elements(nullif(v_line -> 'addons', 'null'::jsonb)) a),
      'removals',     nullif(v_line -> 'removals', 'null'::jsonb),
      'note',         v_line ->> 'note',
      'deal',         nullif(v_line -> 'deal', 'null'::jsonb)
    ));
  end loop;

  perform set_config('app.stock_reason', '', true);
  perform set_config('app.stock_order_id', '', true);

  -- Receipt for the person who just ordered — never confirm_token.
  return jsonb_build_object(
    'ok',             true,
    'order_id',       v_order.id,
    'order_number',   v_order.order_number,
    'display_number', v_order.display_number,
    'items',          v_receipt,
    'subtotal',       v_subtotal,
    'delivery_fee',   v_fee,
    'free_delivery',  v_free,
    'total',          v_subtotal + v_fee + v_gift_fee + v_tva_added,
    'tva',            case when v_tva_on then jsonb_build_object(
                        'rate', v_shop.tva_rate, 'included', v_shop.tva_included,
                        'amount', v_tva, 'added', v_tva_added,
                        'number', nullif(trim(coalesce(v_shop.tva_number, '')), '')) end,
    'extra_fees',     v_fees,
    'gift_wrap',      v_gift_wrap,
    'gift_message',   v_gift_msg,
    'fulfil_date',    v_day,
    'fulfil_time',    to_char(v_time, 'HH24:MI'),
    'table_number',   v_table,
    'customer_name',  coalesce(v_guest, nullif(v_name, '')),
    'table',          case when v_tmode then jsonb_build_object(
                        'bill_id', v_bill.id, 'round_no', v_round, 'held', v_held, 'table', v_tbl.name) end,
    'method',         v_method,
    'governorate',    v_gov,
    'district',       v_district,
    'city',           v_city,
    'area',           v_area_name,
    'lat',            v_lat,
    'lng',            v_lng,
    'payment_method', 'cod'
  );
end;
$$;


-- ---------------------------------------------------------------------
-- What the shop knows about a phone (its own orders only)
-- ---------------------------------------------------------------------
create function public.customer_lookup(p_shop uuid, p_phone text)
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
        where o.customer_id = v_cust.id and o.method = 'delivery' and o.table_bill_id is null and o.street is not null
        order by lower(coalesce(o.area_name, '')), lower(coalesce(o.governorate, '')), lower(coalesce(o.district, '')),
                 lower(coalesce(o.city, '')), lower(coalesce(o.street, '')), lower(coalesce(o.building, '')),
                 lower(coalesce(o.floor, '')), lower(coalesce(o.apartment, '')), o.created_at desc
      ) a order by a.at desc limit 5) b), '[]'::jsonb));
end;
$$;

-- "Refused N× elsewhere": other shops, orders older than 24 h (same rule as orders_risk).
create function private.refused_elsewhere(p_shop uuid, p_phone text)
returns integer
language sql stable security definer set search_path = ''
as $$
  select count(*)::integer from public.delivery_outcomes d
  join public.orders x on x.id = d.order_id
  where d.phone_hash = private.phone_hash(p_phone) and d.outcome = 'refused'
    and d.shop_id <> p_shop and x.created_at < now() - interval '24 hours'
$$;

-- ---------------------------------------------------------------------
-- "+ New order"
-- ---------------------------------------------------------------------
-- p_order: {method: delivery|pickup, source: whatsapp|instagram|phone|other, name, phone, email,
--           governorate, district, city, neighbourhood, street, details, notes, items (= place_order's),
--           area_id, building, floor, apartment, landmark, lat, lng, payment: cod|whish,
--           discount (number, owners), delivery_fee (number, owners; null = the price list's)}
create function public.order_create(p_shop uuid, p_order jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_slug   text;
  v_key    text := encode(extensions.gen_random_bytes(16), 'hex');
  v_disc   numeric;
  v_res    jsonb;
  v_id     uuid;
  v_src    text := p_order ->> 'source';
  v_pay    text := coalesce(nullif(p_order ->> 'payment', ''), 'cod');
  v_extras jsonb;
begin
  perform private.require_right(p_shop, 'create_order');
  if jsonb_typeof(p_order) <> 'object' then raise exception 'Invalid order' using errcode = '22023'; end if;
  if v_src is null or v_src not in ('whatsapp', 'instagram', 'phone', 'other') then
    raise exception 'Please choose where the order came from' using errcode = '22023';
  end if;
  if v_pay not in ('cod', 'whish') then raise exception 'Invalid payment' using errcode = '22023'; end if;
  if jsonb_typeof(p_order -> 'discount') not in ('number', 'null') or jsonb_typeof(p_order -> 'delivery_fee') not in ('number', 'null') then
    raise exception 'Invalid amount' using errcode = '22023';
  end if;
  v_disc := coalesce((p_order ->> 'discount')::numeric, 0);
  if v_disc <> 0 then perform private.require_right(p_shop, 'give_discount'); end if;
  if jsonb_typeof(p_order -> 'delivery_fee') = 'number' then perform private.require_right(p_shop, 'change_delivery_fee'); end if;

  select s.slug into v_slug from public.shops s where s.id = p_shop and s.is_active;
  if v_slug is null then raise exception 'Shop not found' using errcode = '42501'; end if;

  v_extras := jsonb_strip_nulls(jsonb_build_object(
    'shop_order', v_key, 'source', v_src, 'area_id', p_order ->> 'area_id', 'building', p_order ->> 'building',
    'floor', p_order ->> 'floor', 'apartment', p_order ->> 'apartment', 'landmark', p_order ->> 'landmark',
    'lat', p_order -> 'lat', 'lng', p_order -> 'lng', 'discount', p_order -> 'discount',
    'delivery_fee', p_order -> 'delivery_fee'));
  perform set_config('app.shop_order', v_key, true);
  perform set_config('app.order_payment', v_pay, true);
  v_res := public.place_order(v_slug, p_order ->> 'name', p_order ->> 'phone', p_order ->> 'method',
    p_order ->> 'governorate', p_order ->> 'district', p_order ->> 'city', p_order ->> 'neighbourhood',
    p_order ->> 'street', p_order ->> 'details', p_order ->> 'notes', p_order -> 'items', true, v_extras);
  perform set_config('app.shop_order', '', true);
  perform set_config('app.order_payment', '', true);
  if not coalesce((v_res ->> 'ok')::boolean, false) then return v_res; end if;

  v_id := (v_res ->> 'order_id')::uuid;
  update public.orders set shop_discount = v_disc, created_by = (select auth.uid()) where id = v_id;
  if nullif(btrim(coalesce(p_order ->> 'email', '')), '') is not null then
    perform private.set_order_email(v_id, p_order ->> 'email');
  end if;
  -- TVA after the discount (the same spread as rewards).
  if v_disc > 0 then perform private.order_tva_recalc(v_id); end if;
  return (select jsonb_build_object('ok', true, 'order_id', o.id, 'display_number', o.display_number, 'total', o.total)
          from public.orders o where o.id = v_id);
end;
$$;

revoke all on function private.refused_elsewhere(uuid, text) from public, anon, authenticated;
revoke all on function public.customer_lookup(uuid, text), public.order_create(uuid, jsonb) from public, anon;
grant execute on function public.customer_lookup(uuid, text), public.order_create(uuid, jsonb) to authenticated, service_role;
