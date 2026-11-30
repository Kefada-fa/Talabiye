import "server-only";
import { headers } from "next/headers";
import { SHOP_HEADER } from "./shop-url";

/** The link base for this request: "" on the shop's own subdomain, "/<slug>" otherwise. */
export async function shopBaseFor(slug: string): Promise<string> {
  return (await headers()).get(SHOP_HEADER) === slug ? "" : `/${slug}`;
}
