import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameSocket } from "../src/lib/socket";

vi.mock("../src/lib/session", () => ({ getAccessToken: () => Promise.resolve("token") }));

class FakeWebSocket {
  static OPEN = 1;
  static all: FakeWebSocket[] = [];
  readyState = 1;
  sent: { type: string; ts?: number }[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeWebSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as { type: string });
  }
  close() {}
  say(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const latest = () => FakeWebSocket.all.at(-1)!;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Longer than any reconnect policy should wait before its first try. */
const FIRST_RETRY_MS = 5_000;

async function connected(): Promise<{ socket: GameSocket; release: () => void }> {
  const socket = new GameSocket();
  const release = socket.acquire();
  await wait(0);
  latest().onopen?.();
  latest().say({ type: "auth.ok", userId: "u", username: "n" });
  return { socket, release };
}

describe("GameSocket", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    FakeWebSocket.all = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("authenticates first and only sends once accepted", async () => {
    const socket = new GameSocket();
    socket.acquire();
    await wait(0);
    latest().onopen?.();
    expect(latest().sent[0]?.type).toBe("auth");
    expect(socket.send({ type: "queue.leave" })).toBe(false);
    latest().say({ type: "auth.ok", userId: "u", username: "n" });
    expect(socket.getStatus()).toBe("open");
    expect(socket.send({ type: "queue.leave" })).toBe(true);
  });

  it("reconnects after a drop", async () => {
    const { socket } = await connected();
    latest().onclose?.({ code: 1006 });
    expect(socket.getStatus()).toBe("reconnecting");
    await wait(FIRST_RETRY_MS);
    expect(FakeWebSocket.all.length).toBeGreaterThan(1);
  });

  it("stays away when another tab took over, until asked", async () => {
    const { socket } = await connected();
    latest().onclose?.({ code: 4000 });
    await wait(60_000);
    expect(socket.getStatus()).toBe("replaced");
    expect(FakeWebSocket.all).toHaveLength(1);
    socket.takeOver();
    await wait(0);
    expect(FakeWebSocket.all).toHaveLength(2);
  });

  it("stays away when only the message about it arrives, not the close", async () => {
    const { socket } = await connected();
    latest().say({ type: "error", code: "replaced_by_new_connection", message: "" });
    await wait(60_000);
    expect(socket.getStatus()).toBe("replaced");
    expect(FakeWebSocket.all).toHaveLength(1);
  });

  it("notices a dead link when pongs stop", async () => {
    const { socket } = await connected();
    const ping = latest().sent.find((message) => message.type === "ping")!;
    latest().say({ type: "pong", ts: ping.ts });
    await wait(9_000);
    expect(socket.getStatus()).toBe("open");
    await wait(7_500);
    expect(socket.getStatus()).toBe("reconnecting");
  });

  it("survives a screen change and closes after the last one leaves", async () => {
    const { socket, release } = await connected();
    release();
    const next = socket.acquire();
    await wait(3_000);
    expect(socket.getStatus()).toBe("open");
    next();
    await wait(3_000);
    expect(socket.getStatus()).toBe("idle");
  });

  describe("in the background", () => {
    const refuse = () => latest().say({ type: "error", code: "connected_elsewhere", message: "" });
    async function background() {
      const socket = new GameSocket();
      socket.acquire({ background: true });
      await wait(0);
      return socket;
    }

    it("stands by while another tab is connected, and connects once it has gone", async () => {
      const socket = await background();
      expect(latest().url).toContain("background=1");
      refuse();
      expect(socket.getStatus()).toBe("standby");
      // A refresh can meet its own old socket for a while, so ask often at first
      for (let tries = 2; tries <= 6; tries += 1) {
        await wait(2_100);
        expect(FakeWebSocket.all).toHaveLength(tries);
        refuse();
      }
      await wait(10_000);
      expect(FakeWebSocket.all).toHaveLength(6);
      await wait(6_000);
      expect(FakeWebSocket.all).toHaveLength(7);
      latest().say({ type: "auth.ok", userId: "u", username: "n" });
      expect(socket.getStatus()).toBe("open");
    });

    it("takes the connection as soon as a game needs it", async () => {
      const socket = await background();
      refuse();
      const release = socket.acquire();
      await wait(0);
      expect(latest().url).not.toContain("background");
      latest().say({ type: "auth.ok", userId: "u", username: "n" });
      // The game is over but the page stays: keep the connection
      release();
      await wait(3_000);
      expect(socket.getStatus()).toBe("open");
    });

    it("steps aside quietly when a game opens elsewhere", async () => {
      const socket = await background();
      latest().say({ type: "auth.ok", userId: "u", username: "n" });
      latest().say({ type: "error", code: "replaced_by_new_connection", message: "" });
      expect(socket.getStatus()).toBe("standby");
      await wait(2_500);
      expect(latest().url).toContain("background=1");
    });

    it("tries again properly if a game opened while it was being refused", async () => {
      const socket = await background();
      socket.acquire();
      refuse();
      await wait(0);
      expect(latest().url).not.toContain("background");
    });
  });
});
