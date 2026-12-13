import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
// @ts-expect-error JS module in server
import { handleNodeApi } from "./server/api.js";

export default defineConfig(({ mode }) => {
  const loaded = loadEnv(mode, process.cwd(), "");
  const serverEnv = { ...loaded, ...process.env };

  const apiMiddleware = async (req: any, res: any, next: () => void) => {
    if (req.url && (req.url === "/api/store" || req.url === "/api/owner" || req.url.startsWith("/api/"))) {
      try {
        await handleNodeApi(req, res, serverEnv);
      } catch (err: unknown) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : "Server error" }));
      }
    } else {
      next();
    }
  };

  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "jamu-api-middleware",
        configureServer(server) {
          server.middlewares.use(apiMiddleware);
        },
        configurePreviewServer(server) {
          server.middlewares.use(apiMiddleware);
        }
      }
    ],
    server: {
      port: 3000,
      host: "0.0.0.0"
    },
    preview: {
      port: 3000,
      host: "0.0.0.0"
    }
  };
});
