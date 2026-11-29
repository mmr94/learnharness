import { defineConfig, devices } from "@playwright/test";
import os from "node:os";
import path from "node:path";

const artifacts = process.env.LH_MOBILE_QA_ARTIFACTS ?? path.join(os.tmpdir(), "learnharness-mobile-qa-artifacts", String(Date.now()));

export default defineConfig({
	testDir: "./tests/mobile-e2e",
	testMatch: "**/*.spec.ts",
	fullyParallel: false,
	workers: 1,
	forbidOnly: Boolean(process.env.CI),
	retries: 0,
	timeout: 60_000,
	expect: { timeout: 10_000 },
	outputDir: path.join(artifacts, "test-results"),
	reporter: [["list"], ["html", { outputFolder: path.join(artifacts, "report"), open: "never" }]],
	use: { locale: "fr-FR", timezoneId: "Europe/Paris", trace: "retain-on-failure", screenshot: "only-on-failure", video: "retain-on-failure" },
	projects: [
		{ name: "iphone-webkit", use: { ...devices["iPhone 13"], browserName: "webkit" } },
		{ name: "iphone-small-webkit", use: { ...devices["iPhone SE (3rd gen)"], browserName: "webkit" } },
		{ name: "android-chromium", use: { ...devices["Pixel 7"], browserName: "chromium", channel: "chromium" } },
	],
});
