import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { verifyAccessToken } from "../../src/lib/crypto.js";
import { getTestApp, getTestRedis } from "./setup.js";

interface Tokens {
  accessToken: string;
  refreshToken: string;
  error?: string;
}
const post = async (path: string, body: object, token = "") => {
  const response = await request(getTestApp()).post(`/auth/${path}`).set("Authorization", `Bearer ${token}`).send(body);
  return { status: response.status, body: response.body as Tokens };
};
const sam = { username: "sam", password: "Correct-horse1" };
const refresh = (refreshToken: string) => post("refresh", { refreshToken });

beforeEach(async () => {
  const limits = await getTestRedis().keys("ratelimit:*");
  if (limits.length > 0) await getTestRedis().del(limits);
});

describe("accounts", () => {
  it("registers, and signs in with the right password only", async () => {
    const created = await post("register", sam);
    expect(created.status).toBe(201);
    const signedIn = await post("login", sam);
    expect(signedIn.status).toBe(200);
    const id = async (token: string) => (await verifyAccessToken(token))?.userId;
    expect(await id(signedIn.body.accessToken)).toBe(await id(created.body.accessToken));

    const wrong = await post("login", { ...sam, password: "Wrong-horse1" });
    const stranger = await post("login", { ...sam, username: "nobody" });
    expect([wrong.status, stranger.status]).toEqual([401, 401]);
    expect(wrong.body).toEqual(stranger.body); // doesn't say which names exist
  });

  it("gives a name to one of two people who ask at once", async () => {
    const results = await Promise.all([post("register", sam), post("register", sam)]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
  });

  it("refuses bad input", async () => {
    for (const body of [{}, { username: "sam" }, { ...sam, password: "x" }, { ...sam, username: "" }, { ...sam, admin: true }]) {
      expect((await post("register", body)).body.error).toBe("validation_error");
    }
  });

  it("lets a guest in without a password, and nobody else as them", async () => {
    const guest = await post("guest", {});
    expect(guest.status).toBe(201);
    const { userId } = (await verifyAccessToken(guest.body.accessToken))!;
    const profile = await request(getTestApp()).get(`/users/${userId}`);
    const { username } = profile.body as { username: string };
    expect((await post("login", { username, password: "anything at all" })).status).toBe(401);
  });

  it("stops password guessing", async () => {
    const guesses = [];
    for (let i = 0; i < 6; i += 1) guesses.push((await post("login", { ...sam, password: "guess number" })).status);
    expect(guesses).toEqual([401, 401, 401, 401, 401, 429]);
  });
});

describe("staying signed in", () => {
  it("swaps a refresh token once; the old one is dead", async () => {
    const { body: first } = await post("guest", {});
    const second = await refresh(first.refreshToken);
    expect(second.status).toBe(200);
    expect((await refresh(first.refreshToken)).status).toBe(401);
    expect((await refresh(second.body.refreshToken)).status).toBe(200);
  });

  it("lets one of two tabs use the same refresh token", async () => {
    const { body } = await post("guest", {});
    const results = await Promise.all([refresh(body.refreshToken), refresh(body.refreshToken)]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 401]);
  });

  it("ends the session on sign out, which needs a valid token", async () => {
    const { body } = await post("guest", {});
    const { refreshToken } = body;
    expect((await post("logout", { refreshToken }, "forged")).status).toBe(401);
    expect((await post("logout", { refreshToken }, body.accessToken)).status).toBe(200);
    expect((await refresh(refreshToken)).status).toBe(401);
  });
});
