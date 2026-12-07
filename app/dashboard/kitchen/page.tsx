import { redirect } from "next/navigation";

/** The kitchen screen moved to Live → Kitchen (Step 11). Old links and bookmarks still work. */
export default function KitchenPage() {
  redirect("/dashboard/live?tab=kitchen");
}
