import type { Config } from 'tailwindcss'
import defaultColors from 'tailwindcss/colors'

const config: Config = {
  darkMode: 'class',
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        primary: '#DC143C',
        'primary-dark': '#B91C1C',
        'primary-light': '#EF4444',
        dark: {
          900: '#0e0d12',
          800: '#16151c',
          700: '#1f1e26',
          600: '#2a2932',
        },
        // ── Slate-palette override for black + red night-mode (2026-05-20) ──
        // Stock Tailwind slate-800/900/950 are blue-tinted (slate-900 =
        // #0F172A — distinctly cool). Every component using
        // `dark:bg-slate-900` was rendering as a blue panel against the
        // new pure-black body. Override the three darkest shades to true
        // black so dark-mode panels match the body without rewriting
        // every component.
        //
        // Lower shades (50–700) keep their default values — those are
        // used for borders + text in BOTH light and dark mode and the
        // subtle blue tint reads fine there. Alpha variants like
        // `bg-slate-900/40` automatically inherit the new value (Tailwind
        // builds rgba() from the base color).
        //
        // Same override for zinc 800/900/950 — zinc isn't as blue but
        // still has a slight green tint that clashes with the red theme.
        // Elevation ladder over the gradient canvas (2026-06-09): not pure
        // black — a warm charcoal so panels sit ABOVE the canvas with depth
        // (Topstep-style). 950 = deepest, 900 = standard card, 800 = input/hover.
        slate: {
          ...(defaultColors.slate as Record<string | number, string>),
          800: '#1d1b24',
          900: '#141219',
          950: '#0b0a0f',
        },
        zinc: {
          ...(defaultColors.zinc as Record<string | number, string>),
          800: '#1d1b24',
          900: '#141219',
          950: '#0b0a0f',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'monospace'],
      },
    },
  },
  plugins: [],
}
export default config
