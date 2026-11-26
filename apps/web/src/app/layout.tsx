import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "Extraction review",
  description: "Review LLM-extracted values against their source passages",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link href="/" className="brand">
            Extraction review
          </Link>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
