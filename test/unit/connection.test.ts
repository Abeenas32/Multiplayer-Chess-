import { EventEmitter } from "node:events";
import type { Redis } from "ioredis";
import { expect, it } from "vitest";
import type { WebSocket } from "ws";
import { Connection } from "../../src/ws/connection.js";

class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  binaryType = "";
  log: string[] = [];
  send(data: string): void {
    this.log.push((JSON.parse(data) as { code: string }).code);
  }
  close(code: number): void {
    this.log.push(`close ${code}`);
  }
}

it("tells a replaced client why in a message, before the close frame", () => {
  const socket = new FakeSocket();
  const connection = new Connection(socket as unknown as WebSocket, {
    redis: {} as Redis,
    userId: "u",
    username: "n",
    send: () => Promise.resolve(),
    onClose: () => {},
    onGameChange: () => {},
  });
  connection.closeReplaced();
  expect(socket.log).toEqual(["replaced_by_new_connection", "close 4000"]);
  expect(connection.wasReplaced()).toBe(true);
});
