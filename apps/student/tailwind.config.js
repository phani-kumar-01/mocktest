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
          300: '#d98c8c',
          500: '#c85a5a',
          600: '#b44c4c',
          700: '#943a3a',
        },
        ink: '#2a2424',
        surface: '#fcfafa',
        line: '#e8dfdf',
      },
    },
  },
  plugins: [],
}
