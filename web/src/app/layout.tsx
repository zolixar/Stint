import type { Metadata } from "next";
import { IBM_Plex_Mono, Nunito, Source_Serif_4 } from "next/font/google";
import { Suspense } from "react";

import { SampleBanner, Trouble } from "@/components/notices";
import { Rail } from "@/components/rail";

import "./globals.css";

const nunito = Nunito({
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
  variable: "--font-nunito",
});
const sourceSerif = Source_Serif_4({ subsets: ["latin"], variable: "--font-source-serif" });
const plexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-plex-mono",
});

export const metadata: Metadata = {
  title: { default: "Stint", template: "%s | Stint" },
  description: "A resume for each job you apply to, made on your own Mac.",
};

const THEME_INIT = `try{if(localStorage.getItem("stint-theme")==="light"){document.documentElement.dataset.theme="light"}}catch{}`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${nunito.variable} ${sourceSerif.variable} ${plexMono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
      </head>
      <body className="min-h-screen bg-ground text-ink md:grid md:grid-cols-[15.25rem_1fr]">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-[12px] focus:bg-brand focus:px-3.5 focus:py-2 focus:font-display focus:text-sm focus:font-bold focus:text-brand-ink"
        >
          Skip to content
        </a>
        <Rail>
          <Suspense>
            <Trouble />
          </Suspense>
        </Rail>
        <main id="main-content" className="min-w-0 px-5 py-7 md:px-10 md:py-10">
          <Suspense>
            <SampleBanner />
          </Suspense>
          {children}
        </main>
      </body>
    </html>
  );
}
