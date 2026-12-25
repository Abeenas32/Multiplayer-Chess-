import { expect, test, type Browser, type Page } from "@playwright/test";
import { clickMove, guest, playMoves, square } from "./helpers";

test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

async function member(browser: Browser, name: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/register");
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill("Correct-horse-9");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("button", { name: `Account: ${name}` })).toBeVisible();
  return page;
}

/** Whichever of the two is White, once both boards are up. */
async function boards(a: Page, b: Page) {
  await Promise.all([a, b].map((page) => expect(page.locator(".board")).toBeVisible()));
  const aIsWhite = (await a.locator("[data-square]").first().getAttribute("data-square")) === "a8";
  return aIsWhite ? { white: a, black: b } : { white: b, black: a };
}

test("a room link starts an unrated game with someone who isn't signed in", async ({ browser }) => {
  const host = await guest(browser);
  await host.getByRole("button", { name: "Create room" }).click();
  await expect(host.getByRole("heading", { name: "Your room is ready" })).toBeVisible();
  const link = await host.getByLabel("Send this link to a friend").inputValue();

  const friend = await (await browser.newContext()).newPage();
  await friend.goto(link);
  await expect(friend.getByText("You're invited to a game")).toBeVisible();
  await friend.getByRole("button", { name: "Play as a guest" }).click();
  await friend.getByRole("button", { name: "Join game" }).click();

  const game = await boards(host, friend);
  await playMoves(game, ["f2f3", "e7e5", "g2g4"]);
  await clickMove(game.black, "d8h4");
  await expect(game.black.getByRole("dialog")).toContainText("Your rating stays the same");
  await game.black.goto("/history");
  await expect(game.black.locator(".game-row")).toContainText("unrated");

  // The room is used up
  const late = await guest(browser);
  await late.getByLabel("Have a room code?").fill(link);
  await late.getByRole("button", { name: "Go to room" }).click();
  await expect(late.getByText("Someone else already joined")).toBeVisible();
});

test("friends see each other online, and can invite, decline and play", async ({ browser }) => {
  test.setTimeout(90_000);
  const id = Date.now();
  const [sam, alex] = await Promise.all([member(browser, `sam_${id}`), member(browser, `alex_${id}`)]);

  await sam.getByRole("link", { name: "Friends" }).click();
  await sam.getByLabel("Add a friend by username").fill(`alex_${id}`);
  await sam.getByRole("button", { name: "Send request" }).click();
  await expect(sam.getByText("Waiting for an answer")).toBeVisible();

  // Alex is on another page and hears about it there
  await expect(alex.getByText(`sam_${id} wants to be friends`)).toBeVisible();
  await alex.getByRole("link", { name: "Friends 1 waiting" }).click();
  await alex.getByRole("button", { name: "Accept" }).click();
  await expect(alex.locator(".light-on")).toBeVisible();
  await expect(sam.getByText("Online")).toBeVisible();
  await expect(sam.locator(".light-on")).toBeVisible();

  const invite = async (): Promise<void> => {
    await sam.getByRole("button", { name: `Invite alex_${id} to a game` }).click();
    await sam.getByRole("menuitem", { name: "Blitz" }).click();
    await expect(sam.getByRole("heading", { name: "Invite sent" })).toBeVisible();
  };
  await invite();
  await alex.getByRole("button", { name: "Decline" }).click();
  await expect(sam.getByText(`alex_${id} can't play right now`)).toBeVisible();

  // Taking an invite back closes it on the other side
  await invite();
  await expect(alex.locator(".invite")).toBeVisible();
  await sam.getByRole("button", { name: "Cancel room" }).click();
  await expect(alex.locator(".invite")).toBeHidden();

  await invite();
  await alex.getByRole("button", { name: "Join", exact: true }).click();
  const game = await boards(sam, alex);
  await playMoves(game, ["e2e4", "e7e5"]);

  // An idle second tab must not take the live game's connection
  const second = await game.white.context().newPage();
  await second.goto("/friends");
  await expect(second.locator(".light-on")).toBeVisible();
  await second.waitForTimeout(4_000);
  await playMoves(game, ["g1f3", "b8c6"]);
  await expect(square(game.white, "c6")).toHaveAccessibleName(/black knight/);
  await expect(game.white.getByText("so this one is paused")).toBeHidden();

  // Leaving turns the light off
  await alex.context().close();
  await sam.goto("/friends");
  await expect(sam.getByText("Offline")).toBeVisible({ timeout: 15_000 });
});
