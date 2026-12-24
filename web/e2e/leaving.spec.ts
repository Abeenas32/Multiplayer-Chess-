import { expect, test } from "@playwright/test";
import { startGame } from "./helpers";

test("an opponent who leaves for good forfeits", async ({ browser }) => {
  test.setTimeout(75_000);
  const { white, black } = await startGame(browser);
  await black.context().close();
  await expect(white.getByText("Disconnected", { exact: true })).toBeVisible();
  // The server allows 30 seconds, then checks every 5.
  await expect(white.getByRole("dialog")).toContainText("You won", { timeout: 50_000 });
  await white.context().close();
});
