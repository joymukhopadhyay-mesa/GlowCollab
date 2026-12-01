import type { Metadata, Viewport } from "next";
import { Urbanist } from "next/font/google";
import "./globals.css";
import Dock from "./components/Dock";

const urbanist = Urbanist({ subsets: ["latin"], variable: "--font-urbanist", display: "swap" });

export const metadata: Metadata = {
  title: "Glowleaf · Creator outreach",
  description: "Upload a creator roster, negotiate within approved fees, and get one clear outreach summary.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#eeeff1",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={urbanist.variable}>
      <body>
        <div className="backdrop" aria-hidden />
        {children}
        <Dock />
      </body>
    </html>
  );
}
