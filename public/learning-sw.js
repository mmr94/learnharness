/* The trusted reminder worker is deliberately stateless. It neither intercepts
 * fetches nor caches lessons, credentials, API responses or push payloads. */
self.addEventListener('install', event => {
	event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
	event.waitUntil(self.clients.claim());
});

self.addEventListener('push', event => {
	let payload;
	try { payload = event.data?.json(); } catch { /* A malformed push still gets visible, generic feedback. */ }
	const english = payload?.locale === 'en';
	const test = payload?.kind === 'study-reminder-test';
	// Payload text, URL, icon and tag are never authorities for visible content.
	const body = test
		? english ? 'Review reminders are ready on this device.' : 'Les rappels de révision sont prêts sur cet appareil.'
		: english ? 'Your review session is ready. Open LearnHarness when you have a moment.' : 'Votre séance de révision est prête. Ouvrez LearnHarness quand vous avez un moment.';
	event.waitUntil(self.registration.showNotification('LearnHarness', {
		body,
		icon: '/icons/icon-192.png',
		badge: '/icons/icon-192.png',
		tag: test ? 'learnharness-review-test' : 'learnharness-review',
		renotify: false,
	}));
});

self.addEventListener('notificationclick', event => {
	event.notification.close();
	const destination = new URL('/review', self.location.origin).href;
	event.waitUntil((async () => {
		let windows = [];
		try { windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true }); }
		catch { /* Opening the fixed URL remains available when enumeration fails. */ }
		// Keep other open lessons and their drafts intact. Only an already-open
		// global review page is reused; otherwise open the fixed same-origin URL.
		for (const client of windows) {
			if (client.url === destination && typeof client.focus === 'function') {
				await client.focus();
				return;
			}
		}
		await self.clients.openWindow(destination);
	})());
});
