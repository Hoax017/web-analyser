import {
  chromium,
  firefox,
  type BrowserContext,
  type Request,
  type Response,
} from "playwright-core";

import { BidiCapture } from "./bidi.js";
import { encodeBody, errorMessage, isIgnoredUrl, NO_BODY, STATIC_RESOURCE_TYPES, type EncodedBody } from "./filters.js";
import { emit, type AgentConfig, type CapturedExchange } from "./protocol.js";

/** Delay after which a response whose body is never read by the page is recorded anyway. */
const UNFINISHED_FALLBACK_MS = 3_000;

async function readResponseBody(
  response: Response,
  mimeType: string | null,
  maxBytes: number,
): Promise<EncodedBody> {
  try {
    return encodeBody(await response.body(), mimeType, maxBytes);
  } catch {
    // Redirects, evicted resources, etc. have no retrievable body.
    return NO_BODY;
  }
}

export class CaptureSession {
  private paused = false;
  private context: BrowserContext | null = null;
  private bidi: BidiCapture | null = null;
  private readonly attached = new WeakSet<BrowserContext>();
  private readonly recorded = new WeakSet<Request>();
  private readonly pending = new Map<Request, NodeJS.Timeout>();
  private closing = false;

  constructor(private readonly config: AgentConfig) {}

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  async start(): Promise<void> {
    const { target } = this.config;

    if (target.kind === "launch") {
      // Real Chrome + persistent profile + no automation banner: looks like a
      // regular user session for most anti-bot systems.
      const context = await chromium.launchPersistentContext(this.config.userDataDir, {
        channel: "chrome",
        headless: false,
        viewport: null,
        ignoreDefaultArgs: ["--enable-automation"],
        args: ["--disable-blink-features=AutomationControlled", "--start-maximized"],
      });
      this.context = context;
      this.attach(context);
      context.on("close", () => void this.shutdown());

      emit({ type: "ready", browserVersion: context.browser()?.version() ?? "Google Chrome" });
      await this.openStartUrl(context, target.startUrl, false);
      return;
    }

    if (target.kind === "firefoxBidi") {
      this.bidi = new BidiCapture(this.config, () => this.paused, () => void this.shutdown());
      await this.bidi.start(target.endpoint, target.startUrl);
      return;
    }

    if (target.kind === "firefox") {
      const browser = await firefox.connect(target.endpoint);
      let context = browser.contexts()[0] ?? null;
      if (context === null) {
        context = await browser.newContext({ viewport: null });
      }
      this.attach(context);
      browser.on("disconnected", () => void this.shutdown());
      emit({ type: "ready", browserVersion: `Firefox ${browser.version()}` });
      await this.openStartUrl(context, target.startUrl, true);
      return;
    }

    const browser = await chromium.connectOverCDP(target.endpoint);
    const contexts = browser.contexts();
    for (const context of contexts) this.attach(context);
    browser.on("disconnected", () => void this.shutdown());
    emit({ type: "ready", browserVersion: browser.version() });

    const context = contexts[0];
    if (context) await this.openStartUrl(context, target.startUrl, true);
  }

  /** Navigates to the start URL; on a user's browser, a new tab is used so nothing is lost. */
  private async openStartUrl(context: BrowserContext, url: string | null, newTab: boolean): Promise<void> {
    if (!url) return;
    try {
      const page = newTab ? await context.newPage() : (context.pages()[0] ?? (await context.newPage()));
      await page.goto(url);
    } catch (error: unknown) {
      emit({ type: "error", message: `Navigation failed: ${errorMessage(error)}` });
    }
  }

  private attach(context: BrowserContext): void {
    if (this.attached.has(context)) return;
    this.attached.add(context);
    context.on("response", (response) => this.armFallback(response.request()));
    context.on("requestfinished", (request) => this.complete(request, null));
    context.on("requestfailed", (request) =>
      this.complete(request, request.failure()?.errorText ?? "Unknown failure"),
    );
  }

  /**
   * Chrome never reports a request as finished while the page has not read its
   * response body (fire-and-forget `fetch`). Such requests are recorded without
   * body once the response has been received for a while.
   */
  private armFallback(request: Request): void {
    if (this.pending.has(request) || this.recorded.has(request) || !this.shouldCapture(request)) return;
    const timer = setTimeout(() => {
      this.pending.delete(request);
      void this.record(request, null, false);
    }, UNFINISHED_FALLBACK_MS);
    this.pending.set(request, timer);
  }

  private complete(request: Request, failureText: string | null): void {
    const timer = this.pending.get(request);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.pending.delete(request);
    }
    void this.record(request, failureText, true);
  }

  private shouldCapture(request: Request): boolean {
    if (this.paused) return false;
    const url = request.url();
    if (isIgnoredUrl(url)) return false;
    return this.config.captureStaticAssets || !STATIC_RESOURCE_TYPES.has(request.resourceType());
  }

  private async record(request: Request, failureText: string | null, readBody: boolean): Promise<void> {
    if (this.recorded.has(request) || !this.shouldCapture(request)) return;
    this.recorded.add(request);
    try {
      const response = failureText === null ? await request.response() : null;
      const timing = request.timing();
      const startedAt = timing.startTime > 0 ? Math.round(timing.startTime) : Date.now();
      const durationMs = timing.responseEnd >= 0 ? timing.responseEnd : null;

      const mimeType = response ? ((await response.headerValue("content-type")) ?? null) : null;
      const body =
        response && readBody
          ? await readResponseBody(response, mimeType, this.config.maxBodyBytes)
          : NO_BODY;

      const exchange: CapturedExchange = {
        method: request.method(),
        url: request.url(),
        resourceType: request.resourceType(),
        startedAt,
        durationMs,
        requestHeaders: await request.headersArray(),
        requestBody: request.postData(),
        status: response?.status() ?? null,
        statusText: response?.statusText() ?? null,
        mimeType,
        responseHeaders: response ? await response.headersArray() : [],
        responseBody: body.body,
        responseBodyEncoding: body.encoding,
        responseSize: body.size,
        failureText,
      };
      if (!this.paused) emit({ type: "exchange", data: exchange });
    } catch (error: unknown) {
      emit({ type: "log", level: "warn", message: `Capture skipped (${request.url()}): ${errorMessage(error)}` });
    }
  }

  async shutdown(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    try {
      // Only close what we launched; a CDP-attached browser belongs to the user.
      if (this.context && this.config.target.kind === "launch") await this.context.close();
      await this.bidi?.close();
    } catch {
      // Already closed by the user.
    }
    emit({ type: "closed" });
    process.exit(0);
  }
}
