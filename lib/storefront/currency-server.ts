import "server-only";
import { cookies } from "next/headers";
import { CUR_COOKIE, pickCurrency, type Currency } from "./currency";

/** Which currency this customer sees prices in, on this shop (server side). */
export async function getShopCurrency(lbpRate: number | null): Promise<Currency> {
  return pickCurrency(lbpRate, (await cookies()).get(CUR_COOKIE)?.value);
}
