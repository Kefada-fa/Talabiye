import { redirect } from "next/navigation";

/** The Tables board moved to Live → Tables (Step 11). Old links and bookmarks still work. */
export default function TablesPage() {
  redirect("/dashboard/live?tab=tables");
}
