import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pippo — Know who to reach, and why they fit",
  description: "Turn a lead list and an ideal customer profile into a reviewed, outreach-ready prospect list.",
  openGraph: {
    title: "Pippo — Know who to reach, and why they fit",
    description: "Lead qualification with clear company and role match reasons.",
    type: "website",
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
