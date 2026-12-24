// Stops the instance that owns a live game, twice (crash, then clean shutdown),
// and checks that both players can carry on. Needs the production stack running:
//   node test/scale/failover.mjs [http://localhost] [compose project]
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import WebSocket from "ws";

const base = process.argv[2] ?? "http://localhost";
const project = process.argv[3] ?? "chess-prod";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const docker = async (...args) => (await promisify(execFile)("docker", args)).stdout.trim();
const ownerOf = (gameId) =>
  docker("exec", `${project}-redis-1`, "redis-cli", "get", `game:owner:${gameId}`);

class Player {
  ply = 0;
  joined = false;

  static async create() {
    const player = new Player();
    const response = await fetch(`${base}/api/auth/guest`, { method: "POST" });
    player.token = (await response.json()).accessToken;
    player.connect();
    return player;
  }

  connect() {
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws?token=${this.token}`, { origin: base });
    this.ws = ws;
    ws.on("open", () => this.send({ type: "auth", token: this.token }));
    ws.on("message", (data) => this.receive(JSON.parse(data)));
    ws.on("error", () => {});
    ws.on("close", () => {
      this.joined = false;
      if (!this.done) setTimeout(() => this.connect(), 1_000);
    });
  }

  receive(message) {
    if (message.type === "auth.ok") {
      this.send(
        this.gameId ? { type: "game.join", gameId: this.gameId } : { type: "queue.join", timeControl: "rapid" },
      );
    } else if (message.type === "queue.matched") {
      this.gameId = message.gameId;
      this.color = message.color;
      this.send({ type: "game.join", gameId: this.gameId });
    } else if (message.type === "game.state") {
      this.ply = message.ply;
      this.joined = true;
    } else if (message.type === "game.move") {
      this.ply = message.ply + 1;
    } else if (message.type === "error") {
      this.lastError = message.code;
    }
  }

  send(message) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }
}

async function until(check, what, ms = 60_000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

async function run(how) {
  const players = await Promise.all([Player.create(), Player.create()]);
  await until(() => players.every((player) => player.joined), "match");
  const white = players.find((player) => player.color === "w");
  const black = players.find((player) => player.color === "b");

  const play = async (player, move, ply) => {
    let next = 0;
    await until(() => {
      if (players.every((each) => each.ply > ply)) return true;
      if (player.joined && player.ply === ply && Date.now() > next) {
        player.send({ type: "game.move", gameId: player.gameId, move, ply });
        next = Date.now() + 1_500;
      }
      return false;
    }, `${move} (white at ${white.ply}, black at ${black.ply}, last error ${player.lastError})`);
  };

  await play(white, "e2e4", 0);
  await play(black, "e7e5", 1);
  const owner = await ownerOf(white.gameId);
  const container = `${project}-${owner}-1`;
  const start = Date.now();
  const stopped = docker(how, container).then(() => Date.now() - start);
  await sleep(300);
  await play(white, "g1f3", 2);
  await play(black, "b8c6", 3);
  const seconds = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`${how} ${owner}: play resumed after ${seconds}s on ${await ownerOf(white.gameId)}`);
  console.log(`  container stopped in ${((await stopped) / 1000).toFixed(1)}s, exit ${await docker("inspect", "-f", "{{.State.ExitCode}}", container)}`);
  for (const player of players) {
    player.done = true;
    player.ws.close();
  }
  await docker("start", container);
  await sleep(6_000);
}

try {
  await run("kill");
  await run("stop");
} catch (error) {
  console.error("FAILED", error.message);
  process.exitCode = 1;
}
process.exit();
