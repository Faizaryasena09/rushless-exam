/** @type {import('next').NextConfig} */
const appOrigin = (process.env.APP_URL || '').trim().replace(/\/$/, '');

const nextConfig = {
  output: "standalone",
  reactCompiler: true,
  async headers() {
    return [
      {
        // Security headers dasar — aman untuk webview SEB/Rushless Safer.
        // Sengaja TIDAK memakai X-Frame-Options/CSP ketat agar inline script
        // Next.js, editor Jodit, dan webview ujian tidak rusak.
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      {
        // Mencocokkan semua rute API
        source: "/api/:path*",
        headers: [
          // Credentials hanya valid bila origin-nya eksplisit (bukan "*").
          ...(appOrigin
            ? [
                { key: "Access-Control-Allow-Credentials", value: "true" },
                { key: "Access-Control-Allow-Origin", value: appOrigin },
              ]
            : [
                { key: "Access-Control-Allow-Origin", value: "*" },
              ]),
          {
            key: "Access-Control-Allow-Methods",
            value: "GET,DELETE,PATCH,POST,PUT",
          },
          {
            key: "Access-Control-Allow-Headers",
            value:
              "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
