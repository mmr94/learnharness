import assert from "node:assert/strict";
import { it } from "node:test";
import React, { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { ChatSessionComposer } from "../components/composer.tsx";
import { MAX_PHOTO_BYTES, validateMobilePhotos } from "../components/mobile-photo-validation.ts";
import { useMobilePhotos, type MobilePhotos } from "../components/mobile-photos.tsx";

const { document, window } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { React, document, window, IS_REACT_ACT_ENVIRONMENT: true });

const photo = { type: "image", mimeType: "image/png", data: "AQID" } as const;

async function fixture() {
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.createElement("div"));
	let photos!: MobilePhotos;
	function Probe() {
		const state = useMobilePhotos();
		React.useLayoutEffect(() => { photos = state; });
		return null;
	}
	await act(async () => root.render(<Probe />));
	return { get photos() { return photos; }, close: () => act(async () => root.unmount()) };
}

it("limits handoff to canonical native JPEG/PNG blocks within the photo budget", () => {
	const full = { ...photo, mimeType: "image/jpeg", data: Buffer.alloc(MAX_PHOTO_BYTES).toString("base64") };
	assert.equal(validateMobilePhotos(Array(4).fill(full)).length, 4);
	for (const bad of [null, Array(5).fill(photo), [{ ...full, data: full.data + "AQID" }],
		[{ ...photo, mimeType: "image/svg+xml" }], [{ ...photo, data: "AA==" + "%" }], [{ ...photo, path: "/foo" }]])
		assert.throws(() => validateMobilePhotos(bad));
});

it("captures synchronously and never clears a replacement on a delayed acknowledgement", async () => {
	const f = await fixture();
	try {
		const { restore, capture, accepted } = f.photos;
		const replacement = { ...photo };
		await act(async () => {
			restore([photo]);
			const sent = capture();
			assert.equal(sent[0], photo);
			restore([replacement]);
			accepted(sent);
			assert.equal(capture()[0], replacement);
		});
		assert.equal(f.photos.capture, capture);
		assert.equal(f.photos.images[0], replacement);
		await act(async () => f.photos.remove(replacement));
		assert.deepEqual(capture(), []);
	} finally { await f.close(); }
});

it("blocks capture during conversion, rejects malformed or excessive picks and retains the draft", async () => {
	const f = await fixture();
	try {
		const bad = new File(["invalid"], "bad.txt", { type: "text/plain" });
		await act(async () => {
			f.photos.restore([photo]);
			const converting = f.photos.add([bad]);
			assert.ok(f.photos.isBusy());
			assert.throws(f.photos.capture);
			await converting;
		});
		assert.match(f.photos.error!, /Could not prepare/);
		assert.equal(f.photos.busy, false);
		await act(async () => f.photos.add(Array(4).fill(bad)));
		assert.match(f.photos.error!, /up to 4/);
		assert.deepEqual(f.photos.capture(), [photo]);
	} finally { await f.close(); }
});

it("allows a photo alone and keeps the removable preview across a desktop layout change", async () => {
	const f = await fixture();
	try {
		await act(async () => f.photos.restore([photo]));
		for (const mobile of [true, false]) {
			const html = renderToStaticMarkup(<ChatSessionComposer value="" revision={0} busy={false} sendAllowed
				onSend={() => {}} onStop={() => {}} onChange={() => {}} dictationActive={false}
				mobileDictation={mobile ? <button type="button" aria-label="Mic" /> : undefined} photos={f.photos} />);
			const doc = parseHTML(html).document;
			assert.equal(Boolean(doc.querySelector('[data-testid="mobile-photo-input"]')), mobile);
			assert.equal(doc.querySelectorAll('[data-testid="mobile-photo-preview"]').length, 1);
			assert.ok(doc.querySelector('[data-testid="mobile-photo-remove"][type="button"]'));
			assert.ok(doc.querySelector('button[aria-label="Send"]:not([disabled])'));
			assert.ok(!doc.querySelector('button[aria-label="Mic"]'));
		}
	} finally { await f.close(); }
});

it("keeps a single mobile action for dictation, practice and sendable input", () => {
	function action(props: Partial<React.ComponentProps<typeof ChatSessionComposer>>) {
		const html = renderToStaticMarkup(<ChatSessionComposer value="" revision={0} busy={false} sendAllowed
			onSend={() => {}} onStop={() => {}} onChange={() => {}} dictationActive={false}
			mobileDictation={<button type="button" aria-label="Mic" />} {...props} />);
		const buttons = parseHTML(html).document.querySelectorAll("form button");
		assert.equal(buttons.length, 1);
		assert.ok(buttons[0]);
		return buttons[0];
	}
	assert.equal(action({}).getAttribute("aria-label"), "Mic");
	assert.equal(action({ value: " \n " }).getAttribute("aria-label"), "Mic");
	assert.equal(action({ value: "hello" }).getAttribute("aria-label"), "Send");
	assert.equal(action({ pendingInput: true, nextProblem: true }).getAttribute("aria-label"), "Send");
	assert.equal(action({ nextProblem: true }).getAttribute("aria-label"), "Next problem");
	assert.equal(action({ dictationActive: true, value: "partial", busy: true }).getAttribute("aria-label"), "Mic");
	assert.equal(action({ dictationActive: true, nextProblem: true }).getAttribute("aria-label"), "Mic");
	assert.ok(action({ value: "held", sendAllowed: false }).hasAttribute("disabled"));
});
