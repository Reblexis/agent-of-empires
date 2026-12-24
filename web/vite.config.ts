/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { APP_NAME } from "./src/lib/brand.ts";
import manifest from "./manifest-base.json" with { type: "json" };
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { codecovVitePlugin } from "@codecov/vite-plugin";

export const SESSION_WS_PROXY = "^/sessions/.+/(?:ws|live-ws)(?:\\?.*)?$";

// The installed app and its classic worker are served at stable, root-relative URLs.
function dashboardName(): Plugin {
  const files = new Map([
    [
      "manifest.json",
      {
        type: "application/manifest+json",
        source: JSON.stringify({ ...manifest, name: APP_NAME, short_name: APP_NAME }),
      },
    ],
    [
      "sw.js",
      {
        type: "text/javascript",
        source: `const APP_NAME = ${JSON.stringify(APP_NAME)};\n${readFileSync(new URL("./sw.js", import.meta.url), "utf8")}`,
      },
    ],
  ]);
  return {
    name: "dashboard-name",
    transformIndexHtml(html) {
      return html.replaceAll("__APP_NAME__", APP_NAME);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = files.get(req.url?.split("?")[0]?.slice(1) ?? "");
        if (!file) return next();
        res.setHeader("Content-Type", file.type);
        res.end(file.source);
      });
    },
    generateBundle() {
      for (const [fileName, { source }] of files) this.emitFile({ type: "asset", fileName, source });
    },
  };
}

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), "");

  const collectCoverage = env.AOE_COVERAGE === "1";

  const enableBundleAnalysis = command === "build" && !collectCoverage && !!env.CODECOV_TOKEN;

  // VITE_PROXY points `npm run dev` at a running `aoe serve`; read here only so it isn't bundled.
  const httpTarget = (() => {
    const raw = env.VITE_PROXY?.trim();
    if (!raw) return null;
    return /^https?:\/\//.test(raw) ? raw : `http://${raw}`;
  })();

  const proxy = httpTarget
    ? {
        "/api": { target: httpTarget, changeOrigin: true },
        [SESSION_WS_PROXY]: {
          target: httpTarget.replace(/^http/, "ws"),
          ws: true,
          changeOrigin: true,
        },
      }
    : undefined;

  return {
    server: { proxy },
    plugins: [
      dashboardName(),
      react(),
      tailwindcss(),
      // Must come last so it sees the final bundle.
      codecovVitePlugin({
        enableBundleAnalysis,
        bundleName: "agent-of-empires-web",
        uploadToken: env.CODECOV_TOKEN,
        gitService: "github",
      }),
    ],
    build: {
      outDir: "dist",
      emptyOutDir: true,
      chunkSizeWarningLimit: 1500,
      // External maps by default: inline maps slow every Playwright navigation.
      // The live suite opts into inline because `aoe serve` embeds dist/ and serves no .map files.
      sourcemap: collectCoverage ? (env.AOE_COVERAGE_INLINE_SOURCEMAP === "1" ? "inline" : true) : false,
    },
    test: {
      include: ["src/**/*.{test,spec}.{ts,tsx}", "tests/helpers/**/*.test.ts"],
      exclude: ["tests/**/*.spec.{ts,tsx}", "node_modules/**", "dist/**", "src/**/*.types.test.ts"],
      typecheck: {
        enabled: true,
        include: ["src/**/*.types.test.ts"],
        tsconfig: "./tsconfig.vitest.json",
      },
      setupFiles: ["./src/test-setup.ts"],
      coverage: {
        provider: "v8",
        reporter: ["text", "json", "html", "lcov"],
        reportsDirectory: "./coverage/vitest",
        include: ["src/**/*.{ts,tsx}"],
        exclude: [
          "src/**/*.d.ts",
          "src/main.tsx",
          "src/test-setup.ts",
          "src/**/__tests__/**",
          "src/**/*.test.{ts,tsx}",
        ],
      },
    },
  };
});
