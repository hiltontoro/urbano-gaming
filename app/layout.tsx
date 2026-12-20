import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

/**
 * Root layout of the App Router.
 *
 * URBANO Gaming has no React pages: every real page is plain static HTML in public/, "/" is the route handler app/route.ts, and the API is
 * under app/api/. The App Router needs a root layout only because it renders ONE page, the one shown at an address that does not exist
 * (app/not-found.tsx), which used to be Next's English "404 This page could not be found." Spanish, with the URBANO look, is the only reason
 * this file exists. If a React page is ever added here, give it its own title: the one below is the not-found page's.
 */
export const metadata: Metadata = {
  title: "Página no encontrada — URBANO Gaming",
  robots: { index: false, follow: false },
  icons: { icon: "/favicon.ico", apple: "/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  themeColor: "#0a0a0a",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="es">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;600;700;800&display=swap" rel="stylesheet" />
      </head>
      <body>{children}</body>
    </html>
  );
}
