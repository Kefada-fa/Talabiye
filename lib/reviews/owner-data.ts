import "server-only";
import { createClient } from "@/lib/supabase/server";

/** The back office's list of reviews (members read with their own session — RLS). */
export type ReviewStatus = "pending" | "approved" | "hidden";
export type BoReview = {
  id: string;
  createdAt: string;
  stars: number;
  text: string | null;
  name: string | null;
  /** The customer's real name — back office only (the shop shows `name` or Anonymous). */
  customerName: string | null;
  photos: string[];
  status: ReviewStatus;
  reply: string | null;
  orderId: string;
  orderNumber: string;
  liked: string[];
  disliked: string[];
};

export const REVIEW_STATUSES: ReviewStatus[] = ["pending", "approved", "hidden"];

export async function getOwnerReviews(shopId: string, status: ReviewStatus): Promise<{ list: BoReview[]; counts: Record<ReviewStatus, number> }> {
  const supabase = await createClient();
  const [rows, counts] = await Promise.all([
    supabase
      .from("order_reviews")
      .select("id, created_at, stars, text, name_shown, photos, status, reply, order_id, orders (display_number, customers (name)), order_review_items (product_id, thumb)")
      .eq("shop_id", shopId)
      .eq("status", status)
      .order("created_at", { ascending: status !== "pending" ? false : true })
      .limit(200),
    supabase.from("order_reviews").select("status").eq("shop_id", shopId).limit(5000),
  ]);
  if (rows.error) throw new Error(`Could not load reviews: ${rows.error.message}`);
  if (counts.error) throw new Error(`Could not count reviews: ${counts.error.message}`);

  type Row = {
    id: string; created_at: string; stars: number; text: string | null; name_shown: string | null; photos: string[] | null;
    status: ReviewStatus; reply: string | null; order_id: string;
    orders: { display_number: string; customers: { name: string | null } | { name: string | null }[] | null } | { display_number: string; customers: { name: string | null } | null }[] | null;
    order_review_items: { product_id: string; thumb: "up" | "down" }[] | null;
  };
  const list = (rows.data ?? []) as unknown as Row[];

  // Item names (products of the shop; members can read them).
  const ids = [...new Set(list.flatMap((r) => (r.order_review_items ?? []).map((i) => i.product_id)))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data } = await supabase.from("products").select("id, name").in("id", ids);
    for (const p of data ?? []) names.set(p.id as string, p.name as string);
  }
  const nameOf = (id: string) => names.get(id) ?? "";

  const c: Record<ReviewStatus, number> = { pending: 0, approved: 0, hidden: 0 };
  for (const r of counts.data ?? []) c[r.status as ReviewStatus] += 1;

  return {
    counts: c,
    list: list.map((r) => {
      const order = Array.isArray(r.orders) ? r.orders[0] : r.orders;
      const items = r.order_review_items ?? [];
      return {
        id: r.id,
        createdAt: r.created_at,
        stars: r.stars,
        text: r.text,
        name: r.name_shown,
        customerName: (Array.isArray(order?.customers) ? order?.customers[0]?.name : order?.customers?.name)?.trim() || null,
        photos: r.photos ?? [],
        status: r.status,
        reply: r.reply,
        orderId: r.order_id,
        orderNumber: order?.display_number ?? "",
        liked: items.filter((i) => i.thumb === "up").map((i) => nameOf(i.product_id)).filter(Boolean),
        disliked: items.filter((i) => i.thumb === "down").map((i) => nameOf(i.product_id)).filter(Boolean),
      };
    }),
  };
}
