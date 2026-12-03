import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  // Same variables the server uses, so changing SERVER_PORT moves both. Read from the
  // environment or a .env file in web/. Only SERVER_* is loaded, and none of it reaches the browser.
  const env = loadEnv(mode, '.', 'SERVER_');
  const host = env.SERVER_HOST ?? '127.0.0.1';
  const port = env.SERVER_PORT ?? '3000';
  const backend = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;

  return {
    plugins: [react()],
    server: {
      port: 5173,
      strictPort: true,
      // The browser talks only to Vite; these forward to the backend. The Origin header is
      // kept, so the backend's ALLOWED_ORIGINS check still applies.
      proxy: {
        '/api': { target: backend },
        '/health': { target: backend },
        '/ws': { target: backend, ws: true },
      },
    },
  };
});
