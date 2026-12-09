import "server-only";
import { createClient } from "@/lib/supabase/server";
import { t } from "@/lib/i18n";
import { photoUrl } from "@/lib/storefront/photos";
import { isNewMode, type NewMode } from "@/lib/storefront/new-badge";

/**
 * What the Theme and Page sections settings need besides the settings
 * themselves: the shop's items (pickers + live preview), its approved
 * reviews (review highlight — never typed by the owner) and its option
 * types that have colour dots (shade finder). Read with the user's own
 * session (RLS: members of this shop only).
 */
export type DesignProduct = {
  id: string;
  name: string;
  price: number;
  salePrice: number | null;
  saleEndsAt: string | null;
  collection: string | null;
  photo: string | null;
  createdAt: string;
  newMode: NewMode;
  categories: string[];
  brand: string | null;
  optionTypes: { name: string }[];
  kind: string; // "item" | "deal"
};
export type DesignReview = { id: string; rating: number; name: string; text: string | null; product: string };
export type DesignData = { products: DesignProduct[]; reviews: DesignReview[]; swatchOptions: string[] };

export async function getDesignData(shopId: string): Promise<DesignData> {
  const supabase = await createClient();
  const [products, reviews, options] = await Promise.all([
    supabase
      .from("products")
      .select("id, name, price, sale_price, sale_ends_at, collection, categories, brand, created_at, new_mode, kind, product_photos (storage_path, position), product_option_types (name)")
      .eq("shop_id", shopId)
      .eq("is_active", true) // only items customers can see (same as the shop page)
      .order("created_at", { ascending: false })
      .limit(500),
    supabase
      .from("order_reviews")
      .select("id, stars, name_shown, text, created_at, order_review_items (product_id, thumb)")
      .eq("shop_id", shopId)
      .eq("status", "approved")
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("product_option_values")
      .select("swatch, product_option_types (name)")
      .eq("shop_id", shopId)
      .not("swatch", "is", null)
      .limit(2000),
  ]);
  for (const r of [products, reviews, options]) {
    if (r.error) throw new Error(`Could not load the shop page data: ${r.error.message}`);
  }

  type Row = {
    id: string; name: string; price: number | string; sale_price: number | string | null; sale_ends_at: string | null;
    collection: string | null; created_at: string; new_mode: string | null; product_photos: { storage_path: string; position: number }[] | null;
    categories: string[] | null; brand: string | null; product_option_types: { name: string }[] | null; kind: string | null;
  };
  const list: DesignProduct[] = ((products.data ?? []) as unknown as Row[]).map((p) => {
    const first = [...(p.product_photos ?? [])].sort((a, b) => a.position - b.position)[0];
    return {
      id: p.id,
      name: p.name,
      price: Number(p.price),
      salePrice: p.sale_price === null ? null : Number(p.sale_price),
      saleEndsAt: p.sale_ends_at,
      collection: p.collection,
      photo: first ? photoUrl(first.storage_path) : null,
      createdAt: p.created_at,
      newMode: isNewMode(p.new_mode) ? p.new_mode : "auto",
      categories: p.categories ?? [],
      brand: p.brand,
      optionTypes: p.product_option_types ?? [],
      kind: p.kind ?? "item",
    };
  });
  const names = new Map(list.map((p) => [p.id, p.name]));

  type ReviewRow = { id: string; stars: number; name_shown: string | null; text: string | null; order_review_items: { product_id: string; thumb: string }[] | null };
  type OptionRow = { product_option_types: { name: string } | { name: string }[] };
  const optionNames = new Set<string>();
  for (const o of (options.data ?? []) as unknown as OptionRow[]) {
    const types = Array.isArray(o.product_option_types) ? o.product_option_types : [o.product_option_types];
    for (const t of types) if (t?.name) optionNames.add(t.name.trim());
  }

  return {
    products: list,
    reviews: ((reviews.data ?? []) as ReviewRow[]).map((r) => ({
      id: r.id,
      rating: r.stars,
      name: r.name_shown ?? t.reviews.anonymous,
      text: r.text,
      product: names.get((r.order_review_items ?? []).find((i) => i.thumb === "up")?.product_id ?? "") ?? "",
    })),
    swatchOptions: [...optionNames].sort((a, b) => a.localeCompare(b)),
  };
}
