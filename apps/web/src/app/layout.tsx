import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pippo — Lead Qualification",
  description: "Clean, qualify, and export ICP-matched lead lists.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
