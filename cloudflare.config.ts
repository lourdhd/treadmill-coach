import { defineConfig } from "cf/config";

export default defineConfig({
  accountId: "073233fd3a2681c699ab1fefd90e97e6",
  worker: {
    name: "treadmill-coach",
    compatibilityDate: "2026-11-24",
    assets: {
      notFoundHandling: "single-page-application",
    },
  },
});
