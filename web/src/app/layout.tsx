import type { Metadata } from "next";
import { Inter, Source_Serif_4 } from "next/font/google";
import { Suspense } from "react";

import { SampleBanner, Trouble } from "@/components/notices";
import { Rail } from "@/components/rail";
import { THEME_SCRIPT } from "@/lib/theme";

import "./globals.css";

// San Francisco comes with Apple devices, so Inter is never loaded there. The serif is the resume's.
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", preload: false });
const sourceSerif = Source_Serif_4({ subsets: ["latin"], variable: "--font-source-serif" });

export const metadata: Metadata = {
  title: { default: "Stint", template: "%s | Stint" },
  description: "A resume for each job you apply to, made on your own Mac.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      data-theme="light"
      suppressHydrationWarning
      className={`${inter.variable} ${sourceSerif.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-canvas-app text-ink lg:grid lg:grid-cols-[14rem_minmax(0,1fr)]">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-full focus:bg-signal focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-signal"
        >
          Skip to content
        </a>
        <Rail>
          <Suspense>
            <Trouble />
          </Suspense>
        </Rail>
        <main id="main-content" className="min-w-0 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Suspense>
            <SampleBanner />
          </Suspense>
          {children}
        </main>
      </body>
    </html>
  );
}
