/** Capture rules and body encoding shared by the Playwright and WebDriver BiDi backends. */
import type { BodyEncoding } from "./protocol.js";

/** Resource types ignored unless `captureStaticAssets` is enabled. */
export const STATIC_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  "image",
  "media",
  "font",
  "stylesheet",
  "texttrack",
  "manifest",
]);

const IGNORED_SCHEMES = ["data:", "blob:", "chrome-extension:", "moz-extension:", "chrome:", "devtools:", "about:"];

const TEXTUAL_MIME = /^(text\/|application\/(json|.*\+json|xml|.*\+xml|javascript|x-www-form-urlencoded|graphql))/i;

export function isIgnoredUrl(url: string): boolean {
  return IGNORED_SCHEMES.some((scheme) => url.startsWith(scheme));
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface EncodedBody {
  body: string | null;
  encoding: BodyEncoding;
  size: number | null;
}

export const NO_BODY: EncodedBody = { body: null, encoding: "none", size: null };

/** Text is kept (truncated to `maxBytes`), binary only when it fits, as base64. */
export function encodeBody(buffer: Buffer, mimeType: string | null, maxBytes: number): EncodedBody {
  const size = buffer.length;
  if (mimeType !== null && TEXTUAL_MIME.test(mimeType)) {
    return { body: buffer.subarray(0, maxBytes).toString("utf8"), encoding: "utf8", size };
  }
  if (size > maxBytes) {
    return { body: null, encoding: "none", size };
  }
  return { body: buffer.toString("base64"), encoding: "base64", size };
}
