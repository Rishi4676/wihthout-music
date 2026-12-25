/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        void: '#000000',
        obsidian: '#08080C',
        charcoal: {
          DEFAULT: '#101018',
          elevated: '#161621',
          hover: '#1D1D2B',
          border: 'rgba(255, 255, 255, 0.08)',
        },
        violet: {
          accent: '#8B5CF6',
          bright: '#A78BFA',
          glow: '#7C3AED',
          muted: 'rgba(139, 92, 246, 0.16)',
        },
        cobalt: {
          accent: '#3B82F6',
          deep: '#1D4ED8',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
        display: ['Space Grotesk', 'Inter', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        '2xl': '1rem',
        '3xl': '1.5rem',
      },
      boxShadow: {
        glow: '0 0 40px -12px rgba(139, 92, 246, 0.45)',
        'glow-blue': '0 0 48px -16px rgba(59, 130, 246, 0.35)',
        surface: '0 8px 32px rgba(0, 0, 0, 0.45)',
      },
      backgroundImage: {
        'brand-gradient': 'linear-gradient(135deg, #8B5CF6 0%, #3B82F6 100%)',
        'brand-soft': 'linear-gradient(135deg, rgba(139, 92, 246, 0.18) 0%, rgba(59, 130, 246, 0.12) 100%)',
        'surface-sheen': 'linear-gradient(180deg, rgba(255,255,255,0.04) 0%, rgba(255,255,255,0) 100%)',
      },
    },
  },
  plugins: [],
};
