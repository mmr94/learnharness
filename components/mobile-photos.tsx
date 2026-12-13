"use client";

import type { ImageContent } from "@earendil-works/pi-ai";
import { PlusIcon, XIcon } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { MAX_PHOTOS, MAX_PHOTO_BYTES as MAX_BYTES, PHOTO_ERROR as FAILED, validateMobilePhotos } from "./mobile-photo-validation";
import { useTranslate } from "@/components/i18n";

const MAX_SOURCE_BYTES = 20_000_000;
const MAX_EDGE = 1600;
const ACCEPT = "image/png,image/jpeg,image/webp,image/heif,image/heic";

function encode(canvas: HTMLCanvasElement, type: string, quality?: number) {
	return new Promise<Blob>((resolve, reject) => {
		canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(FAILED)), type, quality);
	});
}

async function preparePhoto(file: File): Promise<ImageContent> {
	if (!ACCEPT.split(",").includes(file.type)) throw new Error(FAILED);
	const image = new Image();
	const url = URL.createObjectURL(file);
	const canvas = document.createElement("canvas");
	try {
		// Native image decoding applies the camera orientation. Only the drawn
		// pixels are encoded, never the source file or its EXIF metadata.
		image.src = url;
		await image.decode();
		const width = image.naturalWidth, height = image.naturalHeight;
		if (!width || !height || width * height > 64_000_000) throw new Error(FAILED);
		for (const edge of [MAX_EDGE, 1200, 900, 640]) {
			const scale = Math.min(1, edge / Math.max(width, height));
			canvas.width = Math.max(1, Math.round(width * scale));
			canvas.height = Math.max(1, Math.round(height * scale));
			const ctx = canvas.getContext("2d");
			if (!ctx) throw new Error(FAILED);
			ctx.fillStyle = "#fff";
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
			// Prefer lossless screenshots. Fall back to JPEG before shrinking text.
			let blob = edge === MAX_EDGE && file.type === "image/png" ? await encode(canvas, "image/png") : null;
			if (!blob || blob.size > MAX_BYTES) blob = await encode(canvas, "image/jpeg", edge === MAX_EDGE ? 0.88 : 0.8);
			if (blob.size > MAX_BYTES) continue;
			if (!blob.size || (blob.type !== "image/png" && blob.type !== "image/jpeg")) throw new Error(FAILED);
			const bytes = new Uint8Array(await blob.arrayBuffer());
			let binary = "";
			for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
			return { type: "image", data: btoa(binary), mimeType: blob.type };
		}
		throw new Error(FAILED);
	} finally {
		URL.revokeObjectURL(url);
		canvas.width = canvas.height = 0;
	}
}

type PhotoState = { images: ImageContent[]; busy: boolean; error?: string };
export type MobilePhotos = PhotoState & {
	isBusy(): boolean;
	capture(): ImageContent[];
	accepted(sent: readonly ImageContent[]): void;
	restore(images: readonly ImageContent[]): void;
	add(files: File[]): Promise<void>;
	remove(image: ImageContent): void;
};

/** Refs guard same-tick submits and dictation callbacks that outlive a render.
 * Acknowledging a send only clears the exact images captured for that send. */
export function useMobilePhotos(): MobilePhotos {
	const [state, setState] = useState<PhotoState>({ images: [], busy: false });
	const current = useRef(state);
	const generation = useRef(0);
	const update = useCallback((patch: Partial<PhotoState>) => {
		current.current = { ...current.current, ...patch };
		setState(current.current);
	}, []);
	const isBusy = useCallback(() => current.current.busy, []);
	const capture = useCallback(() => {
		if (current.current.busy) throw new Error("Preparing photos…");
		return current.current.images.slice();
	}, []);
	const accepted = useCallback((sent: readonly ImageContent[]) => {
		if (sent.length) update({ images: current.current.images.filter(image => !sent.includes(image)), error: undefined });
	}, [update]);
	const restore = useCallback((images: readonly ImageContent[]) => {
		validateMobilePhotos(images);
		generation.current++;
		update({ images: images.slice(), busy: false, error: undefined });
	}, [update]);
	const remove = useCallback((image: ImageContent) => accepted([image]), [accepted]);
	const add = useCallback(async (files: File[]) => {
		if (!files.length || current.current.busy) return;
		if (current.current.images.length + files.length > MAX_PHOTOS) return update({ error: "You can attach up to 4 photos." });
		if (files.some(file => file.size >= MAX_SOURCE_BYTES)) return update({ error: "Choose photos smaller than 20 MB each." });
		const id = ++generation.current;
		update({ busy: true, error: undefined });
		try {
			const prepared: ImageContent[] = [];
			for (const file of files) {
				prepared.push(await preparePhoto(file));
				if (id !== generation.current) return;
			}
			update({ images: [...current.current.images, ...prepared], busy: false });
		} catch {
			if (id === generation.current) update({ busy: false, error: FAILED });
		}
	}, [update]);
	return { ...state, isBusy, capture, accepted, restore, add, remove };
}

export function MobilePhotoPicker({ photos, locked }: { photos: MobilePhotos; locked: boolean }) {
	const tr = useTranslate();
	const input = useRef<HTMLInputElement>(null);
	return <>
		<input hidden type="file" multiple ref={input} accept={ACCEPT} data-testid="mobile-photo-input" disabled={locked || photos.busy}
			onChange={event => {
				const files = Array.from(event.currentTarget.files ?? []);
				event.currentTarget.value = "";
				void photos.add(files);
			}} />
		<button type="button" data-testid="attach-files" aria-label={tr("Attach photos or screenshots")}
			className="flex size-11 shrink-0 items-center justify-center rounded-[10px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
			onClick={() => input.current?.click()} disabled={locked || photos.busy}>
			<PlusIcon className="size-5" aria-hidden />
		</button>
	</>;
}

export function MobilePhotoPreview({ photos, locked }: { photos: MobilePhotos; locked: boolean }) {
	const tr = useTranslate();
	if (!photos.images.length && !photos.busy && !photos.error) return null;
	return <div className="w-full min-w-0 space-y-1 px-1 pb-1">
		{photos.images.length > 0 && <div className="flex gap-2 overflow-x-auto">
			{photos.images.map((image, index) => <div key={index} className="relative shrink-0">
				{/* Local, already resized bytes only. */}
				{/* eslint-disable-next-line @next/next/no-img-element */}
				<img data-testid="mobile-photo-preview" className="size-16 rounded-lg border object-cover" draggable={false}
					alt={tr("Photo {number}", { number: index + 1 })} src={`data:${image.mimeType};base64,${image.data}`} />
				<button type="button" data-testid="mobile-photo-remove" disabled={locked}
					aria-label={tr("Remove photo {number}", { number: index + 1 })}
					className="absolute right-0 top-0 flex size-11 items-start justify-end rounded-lg p-1"
					onClick={() => photos.remove(image)}>
					<XIcon className="size-5 rounded-full bg-black/80 p-0.5 text-white" aria-hidden />
				</button>
			</div>)}
		</div>}
		{photos.busy && <p role="status" className="text-sm">{tr("Preparing photos…")}</p>}
		{photos.error && <p role="alert" className="text-sm text-destructive">{tr(photos.error)}</p>}
	</div>;
}
