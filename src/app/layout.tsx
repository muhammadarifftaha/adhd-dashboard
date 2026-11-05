import type { Metadata, Viewport } from "next";
import { Lexend } from "next/font/google";
import localFont from "next/font/local";
import "./globals.css";
import Providers from "./providers";

const lexend = Lexend({
  variable: "--font-sans",
  subsets: ["latin"],
});

// Self-hosted Illinois Mono (SIL OFL). Files live in ./fonts; see fonts/OFL.txt.
const illinoisMono = localFont({
  src: [
    {
      path: "./fonts/IllinoisMono-Regular.ttf",
      weight: "400",
      style: "normal",
    },
    { path: "./fonts/IllinoisMono-Italic.ttf", weight: "400", style: "italic" },
    { path: "./fonts/IllinoisMono-Medium.ttf", weight: "500", style: "normal" },
    {
      path: "./fonts/IllinoisMono-MediumItalic.ttf",
      weight: "500",
      style: "italic",
    },
    { path: "./fonts/IllinoisMono-Bold.ttf", weight: "700", style: "normal" },
    {
      path: "./fonts/IllinoisMono-BoldItalic.ttf",
      weight: "700",
      style: "italic",
    },
  ],
  variable: "--font-illinois-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "ADHD Dashboard",
  description: "A self-hosted daily dashboard designed around how an ADHD brain works.",
  // iOS: launch from the Home Screen as a standalone app (required for web push).
  // The apple-touch-icon comes from ./apple-icon.png, the manifest from ./manifest.ts.
  appleWebApp: { capable: true, title: "ADHD Dash", statusBarStyle: "default" },
};

// Match the header colour (white in light mode, neutral-800 in dark) so the
// browser/OS chrome blends in when installed.
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#262626" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${lexend.variable} ${illinoisMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
