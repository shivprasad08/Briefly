import type { Metadata } from 'next';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import { Newsreader } from 'next/font/google';
import './globals.css';
import { ThemeProvider } from '@/components/theme-provider';
import { THEME_STORAGE_KEY } from '@/lib/theme';
import { Toaster } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';

// Document titles, summaries and answers. Variable font with the optical-size axis.
// next/font has no fallback metrics for Newsreader, so 'swap' could shift text when
// it arrives. It is preloaded; 'optional' uses it when ready and otherwise keeps the
// Georgia fallback for that view instead of shifting.
const newsreader = Newsreader({
  subsets: ['latin'],
  axes: ['opsz'],
  style: ['normal', 'italic'],
  display: 'optional',
  adjustFontFallback: false,
  fallback: ['Georgia', 'serif'],
  variable: '--font-newsreader',
});

export const metadata: Metadata = {
  title: 'Briefly',
  description: 'Upload PDFs, ask questions, and read answers that cite the exact page.',
};

// Runs before paint so a saved dark theme never flashes light. Light is the default.
const themeScript = `(function(){try{var t=localStorage.getItem('${THEME_STORAGE_KEY}');if(t==='dark'){document.documentElement.classList.add('dark');}}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable} ${newsreader.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <link rel="icon" href="/favicon.ico" />
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
      </head>
      <body>
        <ThemeProvider>
          <TooltipProvider>
            {children}
            <Toaster />
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
