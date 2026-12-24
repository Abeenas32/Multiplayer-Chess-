import { useSyncExternalStore } from "react";
import { WS_URL } from "./http";
import type { ClientMessage, ServerMessage } from "./protocol";
import { reconnectDelay } from "./reconnect";
import { getAccessToken } from "./session";

export type SocketStatus =
  | "idle"
  | "connecting"
  | "open"
  | "reconnecting"
  /** Another tab or device took over; reconnecting would just steal it back. */
  | "replaced";

const CLOSE_REPLACED = 4000;
/** Sent just before that close, because some proxies swallow close frames. */
const REPLACED_CODE = "replaced_by_new_connection";
const CLOSE_POLICY = 1008;
const PING_INTERVAL_MS = 10_000;
const PONG_TIMEOUT_MS = 6_000;
const RELEASE_DELAY_MS = 1_500;
const RATE_LIMIT_BACKOFF_MS = 8_000;

type MessageListener = (message: ServerMessage) => void;

/**
 * One socket per user is all the server allows, so the app shares this one.
 * Screens that need it call acquire(); it closes shortly after the last release.
 */
export class GameSocket {
  private ws: WebSocket | null = null;
  private status: SocketStatus = "idle";
  private users = 0;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private pongTimer: ReturnType<typeof setTimeout> | undefined;
  private roundTripMs = 0;
  private readonly messageListeners = new Set<MessageListener>();
  private readonly statusListeners = new Set<() => void>();

  constructor() {
    window.addEventListener("online", () => {
      if (this.status === "reconnecting") this.connectNow();
    });
    window.addEventListener("offline", () => this.drop());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      // Phones freeze background tabs; find out now if the socket survived.
      if (this.status === "reconnecting") this.connectNow();
      else if (this.status === "open") this.ping();
    });
  }

  acquire(): () => void {
    this.users += 1;
    clearTimeout(this.releaseTimer);
    if (this.status === "idle") this.connectNow();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.users -= 1;
      if (this.users > 0) return;
      this.releaseTimer = setTimeout(() => this.disconnect(), RELEASE_DELAY_MS);
    };
  }

  /** Take the connection back after another tab replaced it. */
  takeOver(): void {
    this.connectNow();
  }

  disconnect(): void {
    clearTimeout(this.retryTimer);
    this.attempt = 0;
    this.detach()?.close(1000);
    this.setStatus("idle");
  }

  /** False when the message could not be sent; nothing is queued. */
  send(message: ClientMessage): boolean {
    if (this.status !== "open" || this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  /** Estimated one-way delay, used to correct a running clock. */
  get latencyMs(): number {
    return this.roundTripMs / 2;
  }

  getStatus = (): SocketStatus => this.status;

  onStatus = (listener: () => void): (() => void) => {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  };

  onMessage(listener: MessageListener): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  private setStatus(status: SocketStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.statusListeners.forEach((listener) => listener());
  }

  private connectNow(): void {
    clearTimeout(this.retryTimer);
    this.detach()?.close();
    this.setStatus(this.attempt === 0 ? "connecting" : "reconnecting");
    void this.open();
  }

  private async open(): Promise<void> {
    let token: string | null;
    try {
      token = await getAccessToken();
    } catch {
      this.retry();
      return;
    }
    if (this.status === "idle" || this.ws) return;
    if (!token) {
      this.disconnect();
      return;
    }

    // Browsers can't set headers on a WebSocket, and the server reads the token
    // during the upgrade, so the query string is the only place for it.
    const ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(token)}`);
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token } satisfies ClientMessage));
    ws.onmessage = (event: MessageEvent<string>) => this.receive(event.data);
    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.detach();
      if (event.code === CLOSE_REPLACED) this.setStatus("replaced");
      else this.retry(event.code === CLOSE_POLICY ? RATE_LIMIT_BACKOFF_MS : 0);
    };
  }

  private receive(data: string): void {
    let message: ServerMessage;
    try {
      message = JSON.parse(data) as ServerMessage;
    } catch {
      return;
    }
    if (message.type === "error" && message.code === REPLACED_CODE) {
      this.detach()?.close();
      this.setStatus("replaced");
      return;
    }
    if (message.type === "auth.ok") {
      this.attempt = 0;
      this.setStatus("open");
      this.ping();
      this.pingTimer = setInterval(() => this.ping(), PING_INTERVAL_MS);
    } else if (message.type === "pong") {
      clearTimeout(this.pongTimer);
      if (message.ts !== undefined) {
        const sample = Math.max(0, Math.round(performance.now()) - message.ts);
        this.roundTripMs = this.roundTripMs ? this.roundTripMs * 0.7 + sample * 0.3 : sample;
      }
    }
    this.messageListeners.forEach((listener) => listener(message));
  }

  /** Browsers hide protocol pings, so a dead link is only visible this way. */
  private ping(): void {
    if (!this.send({ type: "ping", ts: Math.round(performance.now()) })) return;
    clearTimeout(this.pongTimer);
    this.pongTimer = setTimeout(() => this.drop(), PONG_TIMEOUT_MS);
  }

  private drop(): void {
    const ws = this.detach();
    if (!ws) return;
    ws.close();
    this.retry();
  }

  /** Forget the current socket so its late events are ignored. */
  private detach(): WebSocket | null {
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws) ws.onopen = ws.onmessage = ws.onclose = null;
    return ws;
  }

  private retry(minimumMs = 0): void {
    if (this.status === "idle") return;
    this.attempt += 1;
    this.setStatus("reconnecting");
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(
      () => this.connectNow(),
      Math.max(minimumMs, reconnectDelay(this.attempt)),
    );
  }
}

export const socket = new GameSocket();

export const useSocketStatus = (): SocketStatus =>
  useSyncExternalStore(socket.onStatus, socket.getStatus);
