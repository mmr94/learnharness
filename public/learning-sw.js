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
	const coach = payload?.kind === 'coach-reminder';
	// Only a bounded, single-line concept label can be interpolated. The
	// server omits it unless the account has explicitly enabled previews.
	const concept = (coach || payload?.kind === 'study-reminder') &&
		typeof payload.concept === 'string' && payload.concept.trim() &&
		Array.from(payload.concept).length <= 64 &&
		!/[\p{C}\p{Zl}\p{Zp}<>@]|:\/\/|www\./iu.test(payload.concept) ? payload.concept.trim() : null;
	let body = test
		? english ? 'Review reminders are ready on this device.' : 'Les rappels de révision sont prêts sur cet appareil.'
		: english ? 'Your review session is ready. Open LearnHarness when you have a moment.' : 'Votre séance de révision est prête. Ouvrez LearnHarness quand vous avez un moment.';
	if (coach) body = english ? 'Your practice session is ready.' : 'Votre séance d’entraînement est prête.';
	if (concept) body = english ? `Ready to review “${concept}”?` : `Un moment pour réviser « ${concept} » ?`;
	event.waitUntil(self.registration.showNotification('LearnHarness', {
		body,
		icon: '/icons/icon-192.png',
		badge: '/icons/icon-192.png',
		tag: test ? 'learnharness-review-test' : 'learnharness-review',
		renotify: false,
		data: { coach },
	}));
});

self.addEventListener('notificationclick', event => {
	event.notification.close();
	const destination = new URL(event.notification.data?.coach === true ? '/coach' : '/review', self.location.origin).href;
	event.waitUntil((async () => {
		let windows = [];
		try { windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true }); }
		catch { /* Opening the fixed URL remains available when enumeration fails. */ }
		// Keep other open lessons and their drafts intact. Only an already-open
		// review or coach page is reused; otherwise open the fixed same-origin URL.
		for (const client of windows) {
			if (client.url === destination && typeof client.focus === 'function') {
				await client.focus();
				if (event.notification.data?.coach === true) client.postMessage('coach-reminder');
				return;
			}
		}
		await self.clients.openWindow(destination);
	})());
});
