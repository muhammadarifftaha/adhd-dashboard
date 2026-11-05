import { expect, test, type Page } from "@playwright/test";

import { ensureAdmin, seedUser } from "./helpers";

let member: { username: string; email: string; password: string };

// Other widgets have buttons with "Add" in their names, so scope to the form
// that holds the reminder title input.
const reminderForm = (page: Page) =>
  page.locator("form").filter({ has: page.getByLabel("Reminder", { exact: true }) });
const addButton = (page: Page) => reminderForm(page).getByRole("button", { name: "Add" });
// Scoped too: Next renders its own invisible role="alert" route announcer.
const formAlert = (page: Page) => reminderForm(page).getByRole("alert");

async function signIn(page: Page) {
  await page.goto("/auth/sign-in");
  await page.fill("#username", member.username);
  await page.fill("#password", member.password);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth"), {
    timeout: 30_000,
  });
}

test.describe("reminders widget", () => {
  test.beforeAll(async ({ baseURL }) => {
    await ensureAdmin(baseURL!);
    member = await seedUser(baseURL!, {
      email: "reminders@example.com",
      username: "remindme",
      name: "Remind Me",
    });
  });

  test("adds a reminder, lists it, and cancels it", async ({ page }) => {
    await signIn(page);

    // `exact` keeps this from also matching "Reminder date" / "Reminder time".
    const title = page.getByLabel("Reminder", { exact: true });
    await expect(title).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("No reminders yet")).toBeVisible();

    await title.fill("Buy oat milk");
    await addButton(page).click();

    // Added: toast, cleared input, and the reminder in the list with a cancel button.
    await expect(page.getByText(/Reminder set for/)).toBeVisible();
    await expect(title).toHaveValue("");
    await expect(page.getByText("Buy oat milk")).toBeVisible();
    await expect(page.getByText("No reminders yet")).toHaveCount(0);

    await page.getByRole("button", { name: "Cancel reminder: Buy oat milk" }).click();

    // Cancelled: it stays in the list as history, with no cancel button left.
    await expect(page.getByText(/· Cancelled/)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Cancel reminder: Buy oat milk" }),
    ).toHaveCount(0);
  });

  test("edits a reminder in place, then deletes it", async ({ page }) => {
    await signIn(page);
    const title = page.getByLabel("Reminder", { exact: true });
    await expect(title).toBeVisible({ timeout: 30_000 });

    await title.fill("Water the plants");
    await addButton(page).click();
    await expect(page.getByText("Water the plants")).toBeVisible();

    await page.getByRole("button", { name: "Edit reminder: Water the plants" }).click();
    const editTitle = page.getByLabel("Edit reminder title");
    await expect(editTitle).toHaveValue("Water the plants");

    // An editor with a past time is rejected without leaving edit mode.
    await page.getByLabel("Edit reminder date").fill("2020-01-01");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "future" })).toBeVisible();

    await editTitle.fill("Water the ferns");
    await page.getByLabel("Edit reminder date").fill("2099-01-01");
    await page.getByRole("button", { name: "Save" }).click();

    await expect(page.getByText("Reminder updated.")).toBeVisible();
    await expect(page.getByText("Water the ferns")).toBeVisible();
    await expect(page.getByText("Water the plants")).toHaveCount(0);

    await page.getByRole("button", { name: "Delete reminder: Water the ferns" }).click();
    await expect(page.getByText("Water the ferns")).toHaveCount(0);
  });

  test("validates the title and the time before submitting", async ({ page }) => {
    await signIn(page);
    const title = page.getByLabel("Reminder", { exact: true });
    await expect(title).toBeVisible({ timeout: 30_000 });

    await addButton(page).click();
    await expect(formAlert(page)).toHaveText("Add a title.");

    await title.fill("Too late");
    await page.getByLabel("Reminder date").fill("2020-01-01");
    await addButton(page).click();
    await expect(formAlert(page)).toHaveText("Pick a time in the future.");
  });
});
