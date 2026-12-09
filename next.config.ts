import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // DEVELOPMENT ONLY: lets a phone on the same home Wi-Fi open the dev
  // server (http://192.168.x.x:3000) with all its scripts. Without it,
  // Next.js blocks them and buttons like "More" do nothing.
  // Has no effect on the real (production) website.
  allowedDevOrigins: ["192.168.*.*"],
  // Shop photos + videos come from our own Supabase Storage (public buckets).
  images: {
    remotePatterns: process.env.NEXT_PUBLIC_SUPABASE_URL
      ? [new URL(`${process.env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, "")}/storage/v1/object/public/**`)]
      : [],
  },
  // A review can carry 3 photos of max 300 KB each (+ the form): 1 MB is too tight.
  experimental: {
    serverActions: { bodySizeLimit: "1200kb" },
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
