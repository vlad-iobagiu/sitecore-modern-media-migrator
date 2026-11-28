// Sitecore loads Marketplace apps in an iframe: only the Sitecore hosts (and the app itself) may embed it.
// Same list as Sitecore's Marketplace quick start template; MARKETPLACE_FRAME_ANCESTORS adds more (space separated).
const frameAncestors = [
  "'self'",
  "https://app.sitecorecloud.io",
  "https://marketplace-app.sitecorecloud.io",
  "https://pages.sitecorecloud.io",
  "https://xmapps.sitecorecloud.io",
  ...(process.env.MARKETPLACE_FRAME_ANCESTORS ?? "").split(/\s+/).filter(Boolean),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [{ key: "Content-Security-Policy", value: `frame-ancestors ${frameAncestors.join(" ")}` }],
      },
    ];
  },
};
export default nextConfig;
