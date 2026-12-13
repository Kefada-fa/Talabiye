-- Free item reward: the free piece now INCLUDES its add-ons (e.g. Fries + Spicy mayo +$0.50 = all free).
-- Before, only the item's own price was free and the customer paid the add-ons.
-- Same rule in lib/loyalty/reward.ts (freeUnitIn). Meal deal upgrades were already included.
create or replace function private.free_unit(i public.order_items)
returns numeric
language sql immutable set search_path = ''
as $$
  select greatest(coalesce(i.unit_price, 0), 0)
$$;
