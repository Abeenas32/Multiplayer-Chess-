import { describe, expect, it } from "vitest";
import { getPool } from "../../src/db/client.js";
import "./setup.js";

describe("the database pool", () => {
  it("gives up on slow queries, on the server and when the server never answers", async () => {
    const { rows } = await getPool().query<{ statement_timeout: string }>("SHOW statement_timeout");
    expect(rows[0]!.statement_timeout).toBe("10s");
    expect(getPool().options.query_timeout).toBe(15_000);
  });

  it("gives up waiting when every connection is busy", async () => {
    const busy = await Promise.all(Array.from({ length: 10 }, () => getPool().connect()));
    try {
      const late = getPool().connect().then((client) => client.release());
      await expect(Promise.race([late, new Promise((done) => setTimeout(done, 7_000, "still waiting"))])).rejects.toThrow(
        "timeout",
      );
    } finally {
      busy.forEach((client) => client.release());
    }
  }, 10_000);
});
