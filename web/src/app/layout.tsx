import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DocLens: chat with your documents",
  description: "Ask questions about your own documents, with a source for every answer.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="h-full">{children}</body>
    </html>
  );
}
