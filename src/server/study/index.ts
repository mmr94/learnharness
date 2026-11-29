import { createStudyHttpResponse } from "./http.ts";
import { getStudyRuntime } from "./runtime.ts";

export const studyHttpResponse = createStudyHttpResponse({ getRuntime: getStudyRuntime });
export { initializeStudyRuntime } from "./runtime.ts";
