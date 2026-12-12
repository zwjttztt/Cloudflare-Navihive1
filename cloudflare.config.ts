import { bindings, defineConfig, triggers } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .env.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "cloudflare-navihive1",
		compatibilityDate: "2026-10-01",
		entrypoint: "worker/index.ts",
		observability: {
			enabled: true,
		},
		assets: {
			notFoundHandling: "single-page-application",
			runWorkerFirst: true,
		},
		triggers: [
			triggers.scheduled({
				schedule: "0 * * * *",
			}),
		],
		env: {
			AUTH_ENABLED: bindings.text("true"),
			DB: bindings.d1({
				name: "navigation-db",
				id: "e4f73ada-564f-4a37-89a7-52729d2e8c07",
			}),
			FILES_KV: bindings.kv({
				id: "d08f4b812e314d2fa3bf8fe1d75411a0",
			}),
			ASSETS: bindings.assets(),
		},
	},
});
