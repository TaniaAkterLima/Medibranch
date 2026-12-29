import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Medibranch',
  description: 'Appointments, live queue, lab reports and billing for a multi-branch diagnostic center',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
