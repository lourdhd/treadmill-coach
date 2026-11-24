import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  accountId: "073233fd3a2681c699ab1fefd90e97e6",
  worker: {
    name: "treadmill-coach",
    compatibilityDate: "2026-11-24",
    entrypoint: "./worker/index.ts",
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: true,
    },
    env: {
      ASSETS: bindings.assets(),
      AUTH_PASSWORD: bindings.secret(),
      AUTH_SECRET: bindings.secret(),
    },
  },
});
