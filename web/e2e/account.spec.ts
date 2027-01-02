import { expect, test } from "@playwright/test";

test("register, sign out, and sign back in", async ({ page }) => {
  const username = `e2e_${Date.now()}`;
  const password = "Correct-horse-9";
  await page.goto("/history");
  await expect(page).toHaveURL(/login/);
  await page.getByRole("link", { name: "Create an account" }).click();

  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill("weakpass");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Still needs an uppercase letter, a number, a symbol.")).toBeVisible();

  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  // Back to the page we were sent away from.
  await expect(page.getByRole("heading", { name: "Your games" })).toBeVisible();

  await page.getByRole("button", { name: `Account: ${username}` }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();

  await page.goto("/login");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill("Wrong-horse-9");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toHaveText("Invalid username or password");
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: `Ready to play, ${username}?` })).toBeVisible();
});

test("settings change the board and survive a refresh", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("button", { name: "Play as a guest" }).click();
  await page.getByLabel("Walnut").check();
  await page.reload();
  await expect(page.locator(".mini-board")).toHaveAttribute("data-theme", "walnut");
});

test("a tab left open during an update reloads once to get the new pages", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => Object.assign(window, { old: true }));
  const fail = () =>
    page.evaluate(() => window.dispatchEvent(new Event("vite:preloadError", { cancelable: true })));
  await Promise.all([page.waitForEvent("load"), fail()]);
  expect(await page.evaluate(() => "old" in window)).toBe(false);
  expect(await fail()).toBe(true); // not stopped again, so the error page would show
});

test("unknown addresses, players and games explain themselves", async ({ page }) => {
  await page.goto("/nowhere");
  await expect(page.getByRole("heading", { name: "Illegal move" })).toBeVisible();
  await page.goto("/profile/not-a-player");
  await page.getByRole("button", { name: "Play as a guest" }).click();
  await expect(page.getByText("There's no player here")).toBeVisible();
  await page.goto("/game/00000000-0000-4000-8000-000000000000");
  await expect(page.getByText("We can't find that game")).toBeVisible();
});
