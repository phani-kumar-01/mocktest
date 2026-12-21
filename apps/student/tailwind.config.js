/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#fdf2f2',
          100: '#f9e1e1',
          500: '#c85a5a',
          600: '#b44c4c',
          700: '#943a3a',
        },
        black: '#2a2424',
        white: '#ffffff',
      },
      backgroundColor: {
        black: '#b44c4c',
        white: '#ffffff',
      },
      textColor: {
        black: '#2a2424',
      },
      borderColor: {
        black: '#e8dfdf',
      },
      ringColor: {
        black: '#d98c8c',
      },
      accentColor: {
        black: '#b44c4c',
      }
    },
  },
  plugins: [],
}
