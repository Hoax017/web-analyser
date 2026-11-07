/**
 * Capture from the user's own Firefox through WebDriver BiDi
 * (Firefox started with `--remote-debugging-port`). Playwright cannot attach to
 * a stock Firefox, so the protocol is spoken directly over a WebSocket.
 */
import { encodeBody, errorMessage, isIgnoredUrl, NO_BODY, STATIC_RESOURCE_TYPES, type EncodedBody } from "./filters.js";
import { emit, type AgentConfig, type CapturedExchange, type HttpHeader } from "./protocol.js";

/** Bodies larger than this are not kept by Firefox (text is truncated later anyway). */
const MIN_COLLECTED_BYTES = 20 * 1024 * 1024;

// --- WebDriver BiDi payloads (subset used here) ---------------------------------

interface BytesValue {
  type: "string" | "base64";
  value: string;
}

interface BidiHeader {
  name: string;
  value: BytesValue;
}

interface FetchTimings {
  requestTime: number;
  responseEnd: number;
}

interface RequestData {
  request: string;
  url: string;
  method: string;
  headers: BidiHeader[];
  bodySize: number | null;
  destination: string;
  initiatorType: string | null;
  timings: FetchTimings;
}

interface ResponseData {
  status: number;
  statusText: string;
  mimeType: string;
  headers: BidiHeader[];
  content: { size: number };
}

interface BaseEventParams {
  request: RequestData;
  redirectCount: number;
  timestamp: number;
}

type NetworkEvent =
  | { method: "network.beforeRequestSent"; params: BaseEventParams }
  | { method: "network.responseCompleted"; params: BaseEventParams & { response: ResponseData } }
  | { method: "network.fetchError"; params: BaseEventParams & { errorText: string } };

interface CommandReply {
  id: number;
  type: "success" | "error";
  result?: unknown;
  error?: string;
  message?: string;
}

type DataType = "request" | "response";

// --- Helpers --------------------------------------------------------------------------

/** `ws://host:port` → `ws://host:port/session` (the BiDi endpoint of Firefox). */
export function sessionUrl(endpoint: string): string {
  const url = new URL(endpoint);
  if (url.pathname === "" || url.pathname === "/") url.pathname = "/session";
  return url.toString();
}

function decodeBytes(bytes: BytesValue): Buffer {
  return Buffer.from(bytes.value, bytes.type === "base64" ? "base64" : "utf8");
}

function toHeaders(headers: BidiHeader[]): HttpHeader[] {
  return headers.map((h) => ({ name: h.name, value: decodeBytes(h.value).toString("utf8") }));
}

function headerValue(headers: BidiHeader[], name: string): string | null {
  const header = headers.find((h) => h.name.toLowerCase() === name);
  return header ? decodeBytes(header.value).toString("utf8") : null;
}

/** Maps Fetch `destination` / `initiatorType` to Playwright's resource types. */
export function resourceType(request: Pick<RequestData, "destination" | "initiatorType">): string {
  switch (request.destination) {
    case "document":
    case "iframe":
    case "frame":
      return "document";
    case "style":
      return "stylesheet";
    case "image":
      return "image";
    case "font":
      return "font";
    case "audio":
    case "video":
      return "media";
    case "track":
      return "texttrack";
    case "manifest":
      return "manifest";
    case "script":
    case "worker":
    case "sharedworker":
    case "serviceworker":
      return "script";
  }
  switch (request.initiatorType) {
    case "fetch":
      return "fetch";
    case "xmlhttprequest":
      return "xhr";
    case "beacon":
      return "ping";
    default:
      return "other";
  }
}

// --- Session ---------------------------------------------------------------------------

export class BidiCapture {
  private socket: WebSocket | null = null;
  private nextId = 1;
  private readonly calls = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  /** Start timestamp of each request hop, keyed by `id#redirectCount`. */
  private readonly started = new Map<string, number>();
  private collector: string | null = null;
  private collectsRequestBodies = false;
  private closing = false;

  constructor(
    private readonly config: AgentConfig,
    private readonly isPaused: () => boolean,
    private readonly onClosed: () => void,
  ) {}

  async start(endpoint: string, startUrl: string | null): Promise<void> {
    const url = sessionUrl(endpoint);
    await this.connect(url);

    let version: string;
    try {
      const session = (await this.call("session.new", { capabilities: {} })) as {
        capabilities: { browserVersion?: string };
      };
      version = `Firefox ${session.capabilities.browserVersion ?? ""}`.trim();
    } catch (error: unknown) {
      throw new Error(
        `Firefox refused the session (${errorMessage(error)}). Another tool may already be connected to this port.`,
        { cause: error },
      );
    }

    await this.call("session.subscribe", {
      events: ["network.beforeRequestSent", "network.responseCompleted", "network.fetchError"],
    });
    await this.addCollector();

    emit({ type: "ready", browserVersion: version });
    if (startUrl) await this.openTab(startUrl);
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    // Ends the automation session only: the browser belongs to the user.
    try {
      await this.call("session.end", {});
    } catch {
      // Socket already gone.
    }
    this.socket?.close();
  }

  private connect(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      this.socket = socket;
      let opened = false;
      socket.addEventListener("open", () => {
        opened = true;
        resolve();
      });
      socket.addEventListener("error", () => {
        if (!opened) {
          reject(
            new Error(
              `No Firefox reachable on ${url}. Quit Firefox completely, then start it again with --remote-debugging-port.`,
            ),
          );
        }
      });
      socket.addEventListener("close", () => {
        for (const call of this.calls.values()) call.reject(new Error("Connection to Firefox closed"));
        this.calls.clear();
        if (opened && !this.closing) this.onClosed();
      });
      socket.addEventListener("message", (event) => this.onMessage(String(event.data)));
    });
  }

  private call(method: string, params: Record<string, unknown>): Promise<unknown> {
    const socket = this.socket;
    if (socket === null || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Connection to Firefox closed"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  private onMessage(raw: string): void {
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof message !== "object" || message === null) return;

    if ("id" in message && typeof message.id === "number") {
      const reply = message as CommandReply;
      const call = this.calls.get(reply.id);
      if (call === undefined) return;
      this.calls.delete(reply.id);
      if (reply.type === "error") call.reject(new Error(`${reply.error ?? "error"}: ${reply.message ?? ""}`));
      else call.resolve(reply.result);
      return;
    }
    if ("method" in message) this.onEvent(message as NetworkEvent);
  }

  /** Response bodies (and request bodies when supported) are kept by Firefox until read. */
  private async addCollector(): Promise<void> {
    const maxEncodedDataSize = Math.max(this.config.maxBodyBytes, MIN_COLLECTED_BYTES);
    try {
      const result = (await this.call("network.addDataCollector", {
        dataTypes: ["request", "response"],
        maxEncodedDataSize,
      })) as { collector: string };
      this.collector = result.collector;
      this.collectsRequestBodies = true;
      return;
    } catch {
      // Older Firefox: request bodies cannot be collected.
    }
    try {
      const result = (await this.call("network.addDataCollector", {
        dataTypes: ["response"],
        maxEncodedDataSize,
      })) as { collector: string };
      this.collector = result.collector;
    } catch (error: unknown) {
      emit({
        type: "log",
        level: "warn",
        message: `Response bodies unavailable (Firefox too old?): ${errorMessage(error)}`,
      });
    }
  }

  private async openTab(url: string): Promise<void> {
    try {
      const { context } = (await this.call("browsingContext.create", { type: "tab" })) as { context: string };
      await this.call("browsingContext.navigate", { context, url, wait: "none" });
    } catch (error: unknown) {
      emit({ type: "error", message: `Navigation failed: ${errorMessage(error)}` });
    }
  }

  private onEvent(event: NetworkEvent): void {
    const { request, redirectCount, timestamp } = event.params;
    const key = `${request.request}#${redirectCount}`;
    switch (event.method) {
      case "network.beforeRequestSent":
        this.started.set(key, timestamp);
        return;
      case "network.responseCompleted":
        this.started.delete(key);
        void this.record(event.params, event.params.response, null);
        return;
      case "network.fetchError":
        this.started.delete(key);
        void this.record(event.params, null, event.params.errorText || "Unknown failure");
        return;
    }
  }

  private shouldCapture(request: RequestData): boolean {
    if (this.isPaused() || isIgnoredUrl(request.url)) return false;
    return this.config.captureStaticAssets || !STATIC_RESOURCE_TYPES.has(resourceType(request));
  }

  private async record(params: BaseEventParams, response: ResponseData | null, failureText: string | null): Promise<void> {
    const { request } = params;
    const isRedirect = response !== null && response.status >= 300 && response.status < 400;
    if (!this.shouldCapture(request)) {
      // Firefox keeps collected bodies until they are released.
      if (!isRedirect) this.release(request.request);
      return;
    }
    try {
      const mimeType = response ? (headerValue(response.headers, "content-type") ?? (response.mimeType || null)) : null;
      // A redirect hop shares its id with the final request: its data belongs to the latter.
      const responseBody =
        response && !isRedirect ? await this.readBody(request.request, "response", mimeType) : NO_BODY;
      const requestBody =
        !isRedirect && this.collectsRequestBodies && (request.bodySize ?? 0) > 0
          ? // Read as text, like Playwright's `postData()`.
            await this.readBody(request.request, "request", "text/plain")
          : NO_BODY;

      const { requestTime, responseEnd } = request.timings;
      const startedAt = Math.round(requestTime > 0 ? requestTime : params.timestamp);
      const durationMs = requestTime > 0 && responseEnd > 0 ? responseEnd - requestTime : null;

      const exchange: CapturedExchange = {
        method: request.method,
        url: request.url,
        resourceType: resourceType(request),
        startedAt,
        durationMs,
        requestHeaders: toHeaders(request.headers),
        requestBody: requestBody.body,
        status: response?.status ?? null,
        statusText: response?.statusText ?? null,
        mimeType,
        responseHeaders: response ? toHeaders(response.headers) : [],
        responseBody: responseBody.body,
        responseBodyEncoding: responseBody.encoding,
        responseSize: responseBody.size ?? response?.content.size ?? null,
        failureText,
      };
      if (!this.isPaused()) emit({ type: "exchange", data: exchange });
    } catch (error: unknown) {
      emit({ type: "log", level: "warn", message: `Capture skipped (${request.url}): ${errorMessage(error)}` });
    }
  }

  private async readBody(requestId: string, dataType: DataType, mimeType: string | null): Promise<EncodedBody> {
    if (this.collector === null) return NO_BODY;
    try {
      const { bytes } = (await this.call("network.getData", {
        dataType,
        request: requestId,
        collector: this.collector,
        disown: true,
      })) as { bytes: BytesValue };
      return encodeBody(decodeBytes(bytes), mimeType, this.config.maxBodyBytes);
    } catch {
      // Not collected (too large, cached, no body…).
      return NO_BODY;
    }
  }

  private release(requestId: string): void {
    if (this.collector === null) return;
    const types: DataType[] = this.collectsRequestBodies ? ["request", "response"] : ["response"];
    for (const dataType of types) {
      this.call("network.disownData", { dataType, collector: this.collector, request: requestId }).catch(() => {
        // Nothing was collected for this request.
      });
    }
  }
}
