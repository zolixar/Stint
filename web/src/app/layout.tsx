import type { Metadata } from "next";
import { IBM_Plex_Mono, Public_Sans, Source_Serif_4 } from "next/font/google";
import { Suspense } from "react";

import { SampleBanner, Trouble } from "@/components/notices";
import { Rail } from "@/components/rail";

import "./globals.css";

const publicSans = Public_Sans({ subsets: ["latin"], variable: "--font-public-sans" });
const sourceSerif = Source_Serif_4({ subsets: ["latin"], variable: "--font-source-serif" });
const plexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-plex-mono",
});

export const metadata: Metadata = {
  title: { default: "Stint", template: "%s | Stint" },
  description: "A resume for each job you apply to, made on your own Mac.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${publicSans.variable} ${sourceSerif.variable} ${plexMono.variable}`}
    >
      <body className="min-h-screen md:grid md:grid-cols-[13rem_1fr]">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-[3px] focus:bg-ink focus:px-3 focus:py-1.5 focus:text-sm focus:text-paper"
        >
          Skip to content
        </a>
        <Rail>
          <Suspense>
            <Trouble />
          </Suspense>
        </Rail>
        <main id="main-content" className="min-w-0 px-5 py-8 md:px-10 md:py-10">
          <Suspense>
            <SampleBanner />
          </Suspense>
          {children}
        </main>
      </body>
    </html>
  );
}
