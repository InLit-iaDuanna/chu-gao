const config = {
  plugins: {
    "@tailwindcss/postcss": {},
    // Old Android WebViews (Chrome 73–110): see postcss/old-webview.cjs.
    "./postcss/old-webview.cjs": {},
  },
};

export default config;
