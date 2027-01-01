/** @type {import('next').NextConfig} */
const nextConfig = {
  // Approved public history media live outside the Git repository.
  async rewrites() {
    return [
      { source: "/halloween-2026-fotos/:path*", destination: "https://uyxckhbmcbctsbewnqkb.supabase.co/storage/v1/object/public/halloween-2026-history/:path*" },
      // The host-less duel is one static page: /duelo creates, /duelo/CODE joins or continues (the page reads the code from the address).
      { source: "/duelo", destination: "/duelo.html" },
      { source: "/duelo/:code", destination: "/duelo.html" },
      // URBANO Radar, the same way.
      { source: "/radar", destination: "/radar.html" },
      { source: "/radar/:code", destination: "/radar.html" },
      { source: "/tictactoe", destination: "/linea.html" },
      { source: "/tictactoe/:code", destination: "/linea.html" },
      { source: "/cuatro", destination: "/linea.html" },
      { source: "/cuatro/:code", destination: "/linea.html" },
      { source: "/linea/:code", destination: "/linea.html" },
      // Chess, the same way.
      { source: "/ajedrez", destination: "/ajedrez.html" },
      { source: "/ajedrez/:code", destination: "/ajedrez.html" },
      // URBANO Cruza, the same way.
      { source: "/cruza", destination: "/cruza.html" },
      { source: "/cruza/:code", destination: "/cruza.html" },
    ];
  },
  // Retire only Halloween's public entry points. Other contest IDs and the
  // reusable operator/API remain available for future Community Voting events.
  async redirects() {
    return [
      // gaming.urbanohn.com is the official address. Pages opened on the Vercel address move there, keeping path and query.
      // APIs stay, so a tab already open on the old address keeps working.
      {
        source: "/:path((?!api/|_next/).*)",
        has: [{ type: "host", value: "urbano-gaming-playtest.vercel.app" }],
        destination: "https://gaming.urbanohn.com/:path",
        permanent: false,
      },
      // The hosted Duel was retired (ADR-040): its old address opens the duel two people play on their own.
      {
        source: "/host.html",
        has: [{ type: "query", key: "experience", value: "duel" }],
        destination: "/duelo",
        permanent: false,
      },
      {
        source: "/community-voting-round.html",
        has: [{ type: "query", key: "c", value: "94297d45-986a-423c-a1e9-9438bf1127c5" }],
        destination: "/halloween-2026.html",
        permanent: false,
      },
      {
        source: "/community-voting-round.html",
        missing: [{ type: "query", key: "c" }],
        destination: "/halloween-2026.html",
        permanent: false,
      },
      {
        source: "/community-voting-round-display.html",
        has: [{ type: "query", key: "c", value: "94297d45-986a-423c-a1e9-9438bf1127c5" }],
        destination: "/halloween-2026.html",
        permanent: false,
      },
      // Old pages nothing links to any more: a saved address lands on the page that replaced it.
      { source: "/poker-host.html", destination: "/poker.html", permanent: false },
      { source: "/poker-table.html", destination: "/poker.html", permanent: false },
      { source: "/trivia-playtest.html", destination: "/trivia.html", permanent: false },
      { source: "/quiz-playtest.html", destination: "/", permanent: false },
      { source: "/race.html", destination: "/", permanent: false },
    ];
  },
  // The redemption station page of the venue: never cached, never indexed, never framed, and it may only load its own script and talk to its own server.
  async headers() {
    return [
      {source: "/halloween-2026-fotos/:path*", headers: [{key:"X-Robots-Tag",value:"noindex, noimageindex"},{key:"Cache-Control",value:"public, max-age=0, must-revalidate"}]},
      {
        source: "/canje-the-pub.html",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          {
            key: "Content-Security-Policy",
            value: "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          },
        ],
      },
      // The administration page of the station (it signs an administrator in, so it needs the sign-in script and the auth service, and has no
      // content-security-policy of its own, like the other administration pages): never cached, never indexed, never framed.
      {
        source: "/canje-admin.html",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
};

export default nextConfig;
