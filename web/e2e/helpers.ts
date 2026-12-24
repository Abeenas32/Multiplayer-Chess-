import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";

const BUCKETS = ["Rapid", "Blitz", "Bullet"] as const;
export const timeControl = () => BUCKETS[test.info().parallelIndex % BUCKETS.length]!;

export async function guest(browser: Browser, options: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto("/play");
  await page.getByRole("button", { name: "Play as a guest" }).click();
  await expect(page.getByRole("heading", { name: "Choose a time control" })).toBeVisible();
  return page;
}

export const queue = (page: Page) => page.getByRole("button", { name: timeControl() }).click();

/** Two guests, matched and at the board. */
export async function startGame(browser: Browser, options: BrowserContextOptions = {}) {
  const [a, b] = await Promise.all([guest(browser, options), guest(browser, options)]);
  await Promise.all([queue(a), queue(b)]);
  await Promise.all([a, b].map((page) => expect(page.locator(".board")).toBeVisible()));
  const aIsWhite = (await a.locator("[data-square]").first().getAttribute("data-square")) === "a8";
  return aIsWhite ? { white: a, black: b } : { white: b, black: a };
}

export type Game = Awaited<ReturnType<typeof startGame>>;

export async function clickMove(page: Page, uci: string): Promise<void> {
  await page.locator(`[data-square=${uci.slice(0, 2)}]`).click();
  await page.locator(`[data-square=${uci.slice(2, 4)}]`).click();
}

export const square = (page: Page, name: string) => page.locator(`[data-square=${name}]`);

/** Play alternating moves, waiting for each to reach the other player. */
export async function playMoves(game: Game, moves: string[], start = 0): Promise<void> {
  for (const [index, uci] of moves.entries()) {
    const [mover, other] =
      (start + index) % 2 === 0 ? [game.white, game.black] : [game.black, game.white];
    // Not the highlighted square: on a recapture it is already highlighted.
    const before = (await other.locator(".board").getAttribute("data-fen"))!;
    await clickMove(mover, uci);
    await expect(other.locator(".board")).not.toHaveAttribute("data-fen", before);
  }
}
