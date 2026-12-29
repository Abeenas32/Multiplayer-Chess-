import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import { clickMove, guest, playMoves, square } from "./helpers";

test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

/**
 * Set WEB_PORT_2 to a site on a second backend to put the two friends on
 * different server instances.
 */
const otherSite = process.env.WEB_PORT_2
  ? { baseURL: `http://localhost:${process.env.WEB_PORT_2}` }
  : {};

async function member(browser: Browser, name: string, options: BrowserContextOptions = {}): Promise<Page> {
  const page = await (await browser.newContext(options)).newPage();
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
  const [sam, alex] = await Promise.all([member(browser, `sam_${id}`), member(browser, `alex_${id}`, otherSite)]);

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

test("the friend buttons work after a game, on a profile and on the friends page", async ({ browser }) => {
  test.setTimeout(90_000);
  const id = Date.now();
  const names = { sam: `sue_${id}`, alex: `ali_${id}` };
  const [sam, alex] = await Promise.all([member(browser, names.sam), member(browser, names.alex, otherSite)]);

  await sam.goto("/play");
  await sam.getByRole("button", { name: "Create room" }).click();
  const code = await sam.locator(".room-code").innerText();
  await alex.goto("/play");
  await alex.getByLabel("Have a room code?").fill(code.toLowerCase());
  await alex.getByRole("button", { name: "Go to room" }).click();
  await alex.getByRole("button", { name: "Join game" }).click();
  await boards(sam, alex);

  // After a game
  await sam.getByRole("button", { name: "Resign" }).click();
  await sam.getByRole("dialog").getByRole("button", { name: "Resign" }).click();
  await sam.getByRole("dialog").getByRole("button", { name: "Add friend" }).click();
  await expect(sam.getByRole("button", { name: "Request sent" })).toBeDisabled();
  await alex.getByRole("dialog").getByRole("button", { name: "Accept friend request" }).click();
  await expect(alex.getByRole("button", { name: "Friends", exact: true })).toBeDisabled();
  await expect(sam.getByRole("button", { name: "Friends", exact: true })).toBeDisabled();

  // Removing asks first, and empties the list on both sides
  await sam.goto("/friends");
  await alex.goto("/friends");
  await expect(alex.getByRole("link", { name: names.sam })).toBeVisible();
  await sam.getByRole("button", { name: `Remove ${names.alex}` }).click();
  await sam.getByRole("button", { name: "Keep" }).click();
  await expect(sam.getByRole("link", { name: names.alex })).toBeVisible();
  await sam.getByRole("button", { name: `Remove ${names.alex}` }).click();
  await sam.getByRole("button", { name: "Remove friend" }).click();
  await expect(sam.getByText("None yet.")).toBeVisible();
  await expect(alex.getByText("None yet.")).toBeVisible();

  // Declining and cancelling a request
  const add = async (): Promise<void> => {
    await sam.getByLabel("Add a friend by username").fill(names.alex);
    await sam.getByRole("button", { name: "Send request" }).click();
  };
  await add();
  await alex.getByRole("button", { name: "Decline" }).click();
  await expect(sam.getByText("Waiting for an answer")).toBeHidden();
  await add();
  await expect(alex.getByText("Wants to be friends", { exact: true })).toBeVisible();
  await sam.getByRole("button", { name: "Cancel request" }).click();
  await expect(alex.getByText("Wants to be friends", { exact: true })).toBeHidden();

  // From a profile, with a request sent while Alex was disconnected
  let cutOff = false;
  let drop = (): void => {};
  await alex.context().routeWebSocket(/\/ws\?/, (ws) => {
    if (cutOff) return void ws.close({ code: 3001 });
    ws.connectToServer();
    drop = () => void ws.close({ code: 3001 });
  });
  await alex.reload();
  await expect(alex.getByText("None yet.")).toBeVisible();
  await alex.waitForTimeout(3_000); // until the page is connected again
  cutOff = true;
  drop();
  await add();
  await expect(sam.getByText("Waiting for an answer")).toBeVisible();
  await expect(alex.getByText("Wants to be friends", { exact: true })).toBeHidden();
  cutOff = false;
  await expect(alex.getByText("Wants to be friends", { exact: true })).toBeVisible({ timeout: 20_000 });
  await alex.getByRole("link", { name: names.sam }).click();
  await alex.getByRole("button", { name: "Accept friend request" }).click();
  await expect(alex.getByRole("button", { name: "Friends", exact: true })).toBeVisible();

  // An invite during a game leaves the board alone
  await sam.goto("/play");
  await sam.getByRole("button", { name: "Create room" }).click();
  const link = await sam.getByLabel("Send this link to a friend").inputValue();
  const stranger = await guest(browser);
  await stranger.goto(new URL(link).pathname);
  await stranger.getByRole("button", { name: "Join game" }).click();
  const game = await boards(sam, stranger);
  await sam.setViewportSize({ width: 375, height: 740 });
  await alex.goto("/friends");
  await alex.getByRole("button", { name: `Invite ${names.sam} to a game` }).click();
  await alex.getByRole("menuitem", { name: "Rapid" }).click();
  await expect(sam.locator(".invite")).toBeVisible();
  const card = (await sam.locator(".invite").boundingBox())!;
  const board = (await sam.locator(".board").boundingBox())!;
  expect(card.y).toBeGreaterThanOrEqual(board.y + board.height);
  await playMoves(game, ["e2e4", "e7e5"]);
  await expect(sam.locator(".invite").getByRole("button", { name: "Join" })).toBeDisabled();
  await sam.locator(".invite").getByRole("button", { name: "Decline" }).click();
  await expect(alex.getByText(`${names.sam} can't play right now`)).toBeVisible();
  await playMoves(game, ["g1f3", "b8c6"]);

  // Join unlocks once the game is over
  await alex.getByRole("button", { name: `Invite ${names.sam} to a game` }).click();
  await alex.getByRole("menuitem", { name: "Rapid" }).click();
  await expect(sam.locator(".invite")).toBeVisible();
  await stranger.getByRole("button", { name: "Resign" }).click();
  await stranger.getByRole("dialog").getByRole("button", { name: "Resign" }).click();
  await sam.getByRole("button", { name: "Review game" }).click();
  await sam.locator(".invite").getByRole("button", { name: "Join" }).click();
  await boards(sam, alex);
});
