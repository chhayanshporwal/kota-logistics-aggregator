import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'MCA — Multi-Carrier Aggregator',
  description: 'Multi-Carrier Logistics Aggregation & Hub Orchestration Platform — Kota, Rajasthan',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
