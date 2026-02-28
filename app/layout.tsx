import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Maria",
  description: "Private, secure audio calls. No accounts. No data.",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Maria",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#ffffff",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="antialiased">
      <body className="min-h-svh bg-white text-stone-900">{children}</body>
    </html>
  );
}