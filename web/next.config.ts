import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Amplify Liveness UI + AWS SDK used by Flash Check (闪验)
  transpilePackages: [
    "@aws-amplify/ui-react-liveness",
    "@aws-amplify/ui-react",
    "aws-amplify",
  ],
  serverExternalPackages: ["sharp"],
  outputFileTracingIncludes: {
    "/api/media/thumb": ["./node_modules/sharp/**/*", "./node_modules/@img/**/*"],
  },
  async headers() {
    return [
      {
        source: "/(brand|avatars)/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=2592000, stale-while-revalidate=86400",
          },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=0, must-revalidate",
          },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
  // Canonical host: www → apex (avoids duplicate GSC / SEO properties)
  async redirects() {
    return [
      {
        source: "/:path*",
        has: [{ type: "host", value: "www.talklov.com" }],
        destination: "https://talklov.com/:path*",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
