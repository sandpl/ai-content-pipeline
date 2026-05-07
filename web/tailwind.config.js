/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        paper: '#FAF9F6',
        paperAlt: '#F5F2EC',
        ink: '#1A1814',
        brick: '#B8361F',
        moss: '#2C4A3E',
        nightBg: '#0F0E0C',
        nightPanel: '#17150F',
        nightInk: '#EDE8DD',
      },
      fontFamily: {
        serif: ['Fraunces', 'Instrument Serif', 'Georgia', 'serif'],
        sans: ['"Geist Sans"', 'Inter', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(26,24,20,0.04), 0 6px 18px -6px rgba(26,24,20,0.08)',
        cardHover: '0 2px 4px rgba(26,24,20,0.06), 0 12px 28px -10px rgba(26,24,20,0.14)',
      },
      keyframes: {
        fadeUp: {
          '0%': { opacity: 0, transform: 'translateY(8px)' },
          '100%': { opacity: 1, transform: 'translateY(0)' },
        },
      },
      animation: {
        fadeUp: 'fadeUp 260ms ease-out both',
      },
    },
  },
  plugins: [],
};
