import type { Config } from 'tailwindcss'
import plugin from 'tailwindcss/plugin'

/** "R G B" channel variables -> Tailwind colours with opacity support. */
const token = (name: string) => `rgb(var(--${name}) / <alpha-value>)`

const config: Config = {
  darkMode: 'class',
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
    // Shared class strings (lib/utils.ts, lib/answer-style.ts).
    './lib/**/*.{js,ts,jsx,tsx}',
  ],
  theme: {
    // Type scale (px / line-height). base is the UI size; md is the serif reading size.
    fontSize: {
      xs: ['12px', { lineHeight: '16px' }],
      sm: ['13px', { lineHeight: '18px' }],
      base: ['14px', { lineHeight: '20px' }],
      md: ['16px', { lineHeight: '26px' }],
      lg: ['20px', { lineHeight: '28px' }],
      xl: ['24px', { lineHeight: '32px' }],
      '2xl': ['32px', { lineHeight: '38px' }],
      '3xl': ['44px', { lineHeight: '50px' }],
    },
    fontWeight: {
      normal: '400',
      medium: '500',
      semibold: '600',
    },
    // Borders first: the only shadow is for popovers and menus.
    boxShadow: {
      none: 'none',
      overlay: '0 1px 2px rgba(0,0,0,0.06), 0 4px 12px rgba(0,0,0,0.06)',
    },
    extend: {
      fontFamily: {
        sans: ['var(--font-geist-sans)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['var(--font-geist-mono)', 'ui-monospace', 'SFMono-Regular', 'monospace'],
        serif: ['var(--font-newsreader)', 'ui-serif', 'Georgia', 'serif'],
        // Answers' <em>: Newsreader's italic face (loaded on demand), then the regular face.
        'serif-italic': ['var(--font-newsreader-italic)', 'var(--font-newsreader)', 'ui-serif', 'Georgia', 'serif'],
      },
      colors: {
        paper: token('paper'),
        surface: { DEFAULT: token('surface'), 2: token('surface-2') },
        ink: { DEFAULT: token('ink'), 2: token('ink-2'), 3: token('ink-3') },
        rule: { DEFAULT: token('rule'), strong: token('rule-strong'), control: token('rule-control') },
        danger: token('danger'),
        // Evidence only: CitationMarker and Highlight.
        mark: { DEFAULT: 'var(--mark)', ink: token('mark-ink'), strong: token('mark-strong') },

        // shadcn names
        border: token('border'),
        input: token('input'),
        ring: token('ring'),
        background: token('background'),
        foreground: token('foreground'),
        primary: { DEFAULT: token('primary'), foreground: token('primary-foreground') },
        secondary: { DEFAULT: token('secondary'), foreground: token('secondary-foreground') },
        destructive: { DEFAULT: token('destructive'), foreground: token('destructive-foreground') },
        muted: { DEFAULT: token('muted'), foreground: token('muted-foreground') },
        accent: { DEFAULT: token('accent'), foreground: token('accent-foreground') },
        popover: { DEFAULT: token('popover'), foreground: token('popover-foreground') },
        card: { DEFAULT: token('card'), foreground: token('card-foreground') },
      },
      borderRadius: {
        sm: 'var(--radius-sm)',
        DEFAULT: 'var(--radius-md)',
        md: 'var(--radius-md)',
        lg: 'var(--radius-lg)',
      },
      maxWidth: {
        reading: 'var(--reading-width)',
      },
      transitionDuration: {
        DEFAULT: 'var(--dur-2)',
        1: 'var(--dur-1)',
        2: 'var(--dur-2)',
        3: 'var(--dur-3)',
      },
      transitionTimingFunction: {
        DEFAULT: 'var(--ease)',
        standard: 'var(--ease)',
      },
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'skeleton-pulse': { '0%, 100%': { opacity: '1' }, '50%': { opacity: '0.55' } },
      },
      animation: {
        'fade-in': 'fade-in var(--dur-2) var(--ease) both',
        'skeleton-pulse': 'skeleton-pulse 1.6s var(--ease) infinite',
      },
    },
  },
  plugins: [
    require('@tailwindcss/typography'),
    require('tailwindcss-animate'),
    // Input-modality variants: control heights follow the pointer, not the viewport width.
    plugin(({ addVariant }) => {
      addVariant('pointer-fine', '@media (pointer: fine)')
      addVariant('pointer-coarse', '@media (pointer: coarse)')
    }),
  ],
}

export default config
