/** web-push 4 publishes ESM JavaScript without declarations. Keep only the
 * official, side-effect-free request builder used by this adapter. */
declare module "web-push" {
	export function generateRequestDetails(subscription: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string, options: {
		vapidDetails: { subject: string; publicKey: string; privateKey: string };
		TTL: number;
		contentEncoding: "aes128gcm";
		urgency: "low" | "normal";
		topic: string;
	}): { method: string; endpoint: string; headers: Record<string, string | number>; body: Buffer };
}
