import type { ImageContent } from "@earendil-works/pi-ai";
import { validatePluginSubmissionImageArray } from "@/src/core";

// Keep even a full selection within 2 MiB of base64 for the new-chat
// sessionStorage handoff. The server still validates bytes and model support.
export const MAX_PHOTOS = 4;
export const MAX_PHOTO_BYTES = 384 * 1024;
export const PHOTO_ERROR = "Could not prepare these photos. Try another image or a smaller screenshot.";

export function validateMobilePhotos(value: unknown): ImageContent[] {
	if (!Array.isArray(value) || value.length > MAX_PHOTOS || value.some(image =>
		typeof image?.data !== "string" || image.data.length > MAX_PHOTO_BYTES / 3 * 4 ||
		(image.mimeType !== "image/jpeg" && image.mimeType !== "image/png"))) throw new Error(PHOTO_ERROR);
	return validatePluginSubmissionImageArray(value);
}
