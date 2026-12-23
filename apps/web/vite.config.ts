import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: { assetsInlineLimit: 0 },
  server: {
    host: "127.0.0.1",
    port: 18793,
    // The API checks that Origin matches Host, so the Host header is left as the browser sent it.
    proxy: { "/v1": { target: "http://127.0.0.1:18790", changeOrigin: false } },
  },
});
