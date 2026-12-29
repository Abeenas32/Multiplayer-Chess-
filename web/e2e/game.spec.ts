import { expect, test } from "@playwright/test";
import { clickMove, guest, playMoves, queue, square, startGame } from "./helpers";

// Contexts made from `browser` outlive the test unless closed.
test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

test("two players finish a game and can review it", async ({ browser }) => {
  const game = await startGame(browser);
  await playMoves(game, ["e2e4", "e7e5", "d1h5", "b8c6", "f1c4", "g8f6"]);
  await clickMove(game.white, "h5f7");

  await expect(game.white.getByRole("dialog")).toContainText("You won by checkmate");
  await expect(game.black.getByRole("dialog")).toContainText("You lost by checkmate");
  await expect(game.white.getByRole("dialog")).toContainText(/\+\d+ rating/);

  await game.white.getByRole("button", { name: "Review game" }).click();
  await expect(game.white.getByRole("button", { name: "Qxf7#" })).toHaveAttribute("aria-current", "step");

  // A refresh now loads the saved game over REST.
  await game.white.reload();
  await expect(game.white.getByText("won by checkmate")).toBeVisible();
  await game.white.keyboard.press("ArrowLeft");
  await expect(game.white.getByRole("button", { name: "Nf6" })).toHaveAttribute("aria-current", "step");

  await game.white.goto("/history");
  await expect(game.white.locator(".game-row")).toContainText("Won by checkmate");
});

test("illegal moves go nowhere and it stays your turn", async ({ browser }) => {
  const { white, black } = await startGame(browser);
  await clickMove(white, "e2e5");
  await expect(white.getByText("Your move", { exact: true })).toBeVisible();
  await expect(square(white, "e2")).toHaveAccessibleName(/white pawn/);
  // Black can't move on White's turn.
  await clickMove(black, "e7e5");
  await expect(square(black, "e7")).toHaveAccessibleName(/black pawn/);
});

test("pieces can be dragged, and moved with the keyboard", async ({ browser }) => {
  const { white, black } = await startGame(browser);
  await square(white, "d2").hover();
  await white.mouse.down();
  await square(white, "d4").hover();
  await white.mouse.up();
  await expect(square(black, "d4")).toHaveAccessibleName(/white pawn/);

  await square(black, "e7").focus(); // the board's one tab stop
  await black.keyboard.press("Enter");
  await black.keyboard.press("ArrowDown"); // e8 is off the back; the view is flipped
  await black.keyboard.press("ArrowUp");
  await black.keyboard.press("ArrowUp");
  await black.keyboard.press("ArrowUp");
  await black.keyboard.press("Enter");
  await expect(square(white, "e5")).toHaveAccessibleName(/black pawn/);
});

test("a pawn promotes to the chosen piece", async ({ browser }) => {
  const game = await startGame(browser);
  await playMoves(game, ["e2e4", "d7d5", "e4d5", "c7c6", "d5c6", "g8f6", "c6b7", "b8c6"]);
  await clickMove(game.white, "b7a8");
  await game.white.getByRole("dialog", { name: "Promote pawn to" }).getByRole("button", { name: "knight" }).click();
  await expect(square(game.black, "a8")).toHaveAccessibleName(/white knight/);
});

test("a refresh mid-game restores the board, the turn and the clocks", async ({ browser }) => {
  const game = await startGame(browser);
  await playMoves(game, ["e2e4", "c7c5"]);
  await game.white.reload();
  await expect(square(game.white, "c5")).toHaveAccessibleName(/black pawn/);
  await expect(game.white.getByText("Your move", { exact: true })).toBeVisible();
  await playMoves(game, ["g1f3", "d7d6"]);

  // Both screens agree on Black's clock, which is running on neither side's word.
  const clock = (page: typeof game.white) => page.getByRole("timer", { name: "Black clock" }).innerText();
  expect(await clock(game.white)).toBe(await clock(game.black));
});

test("a move made while offline is played after reconnecting", async ({ browser }) => {
  const game = await startGame(browser);
  await game.white.context().setOffline(true);
  await expect(game.white.getByText("Connection lost")).toBeVisible();
  await expect(game.black.getByText("Disconnected", { exact: true })).toBeVisible();

  await clickMove(game.white, "e2e4");
  await game.white.context().setOffline(false);
  await expect(square(game.black, "e4")).toHaveAccessibleName(/white pawn/);
  await expect(game.black.getByText("Disconnected", { exact: true })).toBeHidden();
  await playMoves(game, ["e7e5"], 1);
});

test("a second tab takes over without the two fighting", async ({ browser }) => {
  const { white } = await startGame(browser);
  const second = await white.context().newPage();
  await second.goto(white.url());
  await expect(second.getByText("Your move", { exact: true })).toBeVisible();
  await expect(white.getByText("in another tab or device")).toBeVisible();
  await second.waitForTimeout(2_500);
  await expect(second.getByText("in another tab or device")).toBeHidden();

  await white.getByRole("button", { name: "Continue here" }).click();
  await clickMove(white, "e2e4");
  await expect(white.getByRole("button", { name: "e4", exact: true })).toBeVisible();
});

test("a replaced tab stays away behind a proxy that swallows close frames", async ({ browser }) => {
  const { white } = await startGame(browser);
  await white.context().routeWebSocket(/\/ws\?/, (ws) => ws.connectToServer().onClose(() => {}));
  await white.reload();
  await expect(white.getByText("Your move", { exact: true })).toBeVisible();

  const second = await white.context().newPage();
  await second.goto(white.url());
  await expect(second.getByText("Your move", { exact: true })).toBeVisible();
  await expect(white.getByText("in another tab or device")).toBeVisible();
  // Longer than it takes a tab to notice a dead connection and reconnect
  await second.waitForTimeout(18_000);
  await expect(second.getByText("in another tab or device")).toBeHidden();
  await clickMove(second, "e2e4");
  await expect(second.getByRole("button", { name: "e4", exact: true })).toBeVisible();
});

test("draw offers can be declined, then accepted", async ({ browser }) => {
  const game = await startGame(browser);
  await game.white.getByRole("button", { name: "Offer draw" }).click();
  await expect(game.white.getByRole("button", { name: "Draw offered" })).toBeDisabled();
  await game.black.getByRole("button", { name: "Decline" }).click();
  await playMoves(game, ["e2e4"]);

  await game.black.getByRole("button", { name: "Offer draw" }).click();
  await game.white.getByRole("button", { name: "Accept draw" }).click();
  await expect(game.white.getByRole("dialog")).toContainText("Game drawn by agreement");
  await expect(game.black.getByRole("dialog")).toContainText("Game drawn by agreement");
});

test("resigning asks first, and a new game starts from the result", async ({ browser }) => {
  const { white, black } = await startGame(browser);
  await white.getByRole("button", { name: "Resign" }).click();
  await white.getByRole("button", { name: "Keep playing" }).click();
  await white.getByRole("button", { name: "Resign" }).click();
  await white.getByRole("dialog").getByRole("button", { name: "Resign" }).click();
  await expect(black.getByRole("dialog")).toContainText("You won by resignation");

  await black.getByRole("dialog").getByRole("button", { name: "New game" }).click();
  await expect(black.getByRole("heading", { name: "Finding an opponent" })).toBeVisible();
  await black.getByRole("button", { name: "Cancel search" }).click();
});

test("cancelling a search leaves the queue on the server", async ({ browser }) => {
  const [quitter, waiting] = await Promise.all([guest(browser), guest(browser)]);
  await queue(quitter);
  await quitter.waitForTimeout(1_000);
  await quitter.getByRole("button", { name: "Cancel search" }).click();
  await queue(waiting);
  await waiting.waitForTimeout(2_000);
  await expect(waiting.getByRole("heading", { name: "Finding an opponent" })).toBeVisible();
  await waiting.getByRole("button", { name: "Cancel search" }).click();
});

test("searching during a live game sends you back to it", async ({ browser }) => {
  const { white } = await startGame(browser);
  await white.goto("/play");
  await queue(white);
  await expect(white.getByText("Finish the game you're playing first.")).toBeVisible();
  await white.getByRole("link", { name: "Return to game" }).click();
  await clickMove(white, "e2e4");
  await expect(white.getByRole("button", { name: "e4", exact: true })).toBeVisible();
});

test("a phone can play by touch without sideways scrolling", async ({ browser }) => {
  const { white, black } = await startGame(browser, {
    viewport: { width: 320, height: 640 },
    hasTouch: true,
    isMobile: true,
  });
  await square(white, "e2").tap();
  await square(white, "e4").tap();
  await expect(square(black, "e4")).toHaveAccessibleName(/white pawn/);
  // Not innerWidth: on phones it grows along with any overflow.
  expect(await white.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(white.getByRole("button", { name: "Resign" })).toBeInViewport();
});
