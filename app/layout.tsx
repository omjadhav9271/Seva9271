import './globals.css';
import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import { AuthProvider } from '@/lib/auth-context';
import AuthGate from '@/components/auth-gate';
import Navbar from '@/components/navbar';
import Footer from '@/components/footer';
import { Toaster } from 'sonner';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

export const metadata: Metadata = {
  title: 'Seva — errands done by trusted people nearby',
  description: 'Post an errand and a verified runner near you picks it up: parcels, medicines, bills, queues, drop-offs. You pay them directly by UPI.',
  keywords: 'errand runner, local help, parcel pickup, medicine pickup, bill payment, queue, India',
  themeColor: '#0d0d0d',
  appleWebApp: { capable: true, title: 'Seva', statusBarStyle: 'black-translucent' },
  openGraph: {
    title: 'Seva — errands done by trusted people nearby',
    description: 'Post an errand; a verified runner nearby picks it up. Pay them directly by UPI.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body className={`${inter.className} bg-[#0d0d0d] text-white min-h-screen`}>
        <AuthProvider>
          <Navbar />
          {/* Every page renders through here, so every page needs a session — see auth-gate.tsx
              for the public list. Navbar and Footer sit OUTSIDE it on purpose: they are the
              chrome the sign-in page itself is drawn in, and they already branch on `user`. */}
          <AuthGate>
            <main>{children}</main>
          </AuthGate>
          <Footer />
          <Toaster
            position="top-right"
            toastOptions={{
              style: {
                background: '#1a1a1a',
                border: '1px solid #2a2a2a',
                color: '#fff',
              },
            }}
          />
        </AuthProvider>
      </body>
    </html>
  );
}
