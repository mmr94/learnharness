/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
		if (process.env.NEXT_PHASE !== "phase-production-build") {
			try { await (await import("./src/server/study/runtime.ts")).initializeStudyRuntime(); }
			catch { console.error("[study] Initialization failed; study pages will offer recovery."); }
			try { await (await import("./src/server/study/micro-queue.ts")).startMicroReviews(); }
			catch { console.error("[study] Automatic review recovery failed."); }
			try { (await import("./src/server/study/coach-runtime.ts")).startCoach(); }
			catch { console.error("[study] Exercise preparation recovery failed."); }
		}
	}
}
