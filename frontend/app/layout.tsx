import type { Metadata } from 'next';
import { GeistSans } from 'geist/font/sans';
import localFont from 'next/font/local';
import { Newsreader } from 'next/font/google';
import './globals.css';
import { ThemeProvider } from '@/components/theme-provider';
import { THEME_STORAGE_KEY } from '@/lib/theme';
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from '@/lib/site';
import { Toaster } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';

// Fonts: Latin only. Only what the first paint renders is preloaded: Newsreader
// regular (the headline) and Geist Sans (UI text). Each is one variable file, so
// every weight comes with it.

// Document titles, summaries and answers. Variable font with the optical-size axis.
// next/font has no fallback metrics for Newsreader, so 'swap' could shift text when
// it arrives. It is preloaded; 'optional' uses it when ready and otherwise keeps the
// Georgia fallback for that view instead of shifting.
const newsreader = Newsreader({
  subsets: ['latin'],
  axes: ['opsz'],
  style: ['normal'],
  display: 'optional',
  adjustFontFallback: false,
  fallback: ['Georgia', 'serif'],
  variable: '--font-newsreader',
});

// Newsreader italic, on its own so it is not preloaded: only <em> in answers uses
// it (Tailwind font-serif-italic). Until it arrives the browser slants the regular
// face of the same family, so 'swap' changes the letterforms but not the layout.
const newsreaderItalic = Newsreader({
  subsets: ['latin'],
  axes: ['opsz'],
  style: ['italic'],
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
  fallback: ['Georgia', 'serif'],
  variable: '--font-newsreader-italic',
});

// Geist Mono, configured as geist/font/mono does but not preloaded: it sets only
// meta-sized text (page refs, citation numbers, kbd), never the first paint.
const GeistMono = localFont({
  src: '../node_modules/geist/dist/fonts/geist-mono/GeistMono-Variable.woff2',
  variable: '--font-geist-mono',
  adjustFontFallback: false,
  preload: false,
  fallback: ['ui-monospace', 'SFMono-Regular', 'Roboto Mono', 'Menlo', 'Monaco', 'Liberation Mono', 'DejaVu Sans Mono', 'Courier New', 'monospace'],
  weight: '100 900',
});

// Icons come from app/icon.tsx and app/apple-icon.tsx; the share image from
// app/opengraph-image.tsx (all rendered at build time).
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: SITE_NAME,
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  openGraph: { type: 'website', siteName: SITE_NAME },
  twitter: { card: 'summary_large_image' },
};

// Runs before paint so a saved dark theme never flashes light. Light is the default.
// The "js" class lets CSS hide scroll-reveal content only when a script will show it.
const themeScript = `(function(){var d=document.documentElement;d.classList.add('js');try{var t=localStorage.getItem('${THEME_STORAGE_KEY}');if(t==='dark'){d.classList.add('dark');}}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable} ${newsreader.variable} ${newsreaderItalic.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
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
