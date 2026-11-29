import { test as base, expect } from "@playwright/test";
import fs from "node:fs";
import { createMobileQaRuntime, prepareMobileQaPayload } from "../../scripts/mobile-qa-runtime.mjs";
import type { MobileQaRuntime } from "./types";

type Payload = { payload: string; taskRoot: string };

export const test = base.extend<{ qa: MobileQaRuntime }, { payload: Payload }>({
	payload: [async ({}, use) => {
		const inherited = process.env.LH_MOBILE_QA_PAYLOAD && process.env.LH_MOBILE_QA_TASK_ROOT;
		const prepared = inherited ? { payload: process.env.LH_MOBILE_QA_PAYLOAD!, taskRoot: process.env.LH_MOBILE_QA_TASK_ROOT! } : prepareMobileQaPayload(process.env.LH_MOBILE_QA_STANDALONE);
		try { await use(prepared); }
		finally { if (!inherited) fs.rmSync(prepared.payload, { recursive: true, force: true }); }
	}, { scope: "worker" }],
	qa: async ({ payload }, use, testInfo) => {
		const runtime = await createMobileQaRuntime(payload);
		await testInfo.attach("synthetic-fixture", { body: JSON.stringify({ origin: runtime.origin, manifest: runtime.manifest, artifactsDirectory: runtime.artifactsDirectory }, null, 2), contentType: "application/json" });
		try { await use(runtime); }
		finally { await runtime.close(); }
	},
	baseURL: async ({ qa }, use) => { await use(qa.origin); },
	page: async ({ page, qa }, use, testInfo) => {
		const pageErrors: string[] = [];
		const onPageError = (error: Error) => pageErrors.push(error.stack || error.message);
		page.on("pageerror", onPageError);
		await page.context().route("**/*", async route => {
			const url = new URL(route.request().url());
			if (["data:", "blob:", "about:"].includes(url.protocol) || url.origin === qa.origin) await route.continue();
			else await route.abort("blockedbyclient");
		});
		try { await use(page); }
		finally {
			page.off("pageerror", onPageError);
			if (pageErrors.length) await testInfo.attach("uncaught-page-errors", { body: JSON.stringify(pageErrors, null, 2), contentType: "application/json" });
			expect(pageErrors, "The mobile flow must not throw uncaught browser JavaScript errors.").toEqual([]);
		}
	},
});

export { expect };
