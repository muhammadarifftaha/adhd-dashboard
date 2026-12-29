import { expect, test, type Locator, type Page } from "@playwright/test";

import { ensureAdmin, seedUser } from "./helpers";

let member: { username: string; email: string; password: string };

async function signIn(page: Page) {
  await page.goto("/auth/sign-in");
  await page.fill("#username", member.username);
  await page.fill("#password", member.password);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth"), { timeout: 30_000 });
  await expect(page.getByLabel("New task", { exact: true })).toBeVisible({ timeout: 30_000 });
}

const modal = (page: Page) => page.getByRole("dialog", { name: "Preferences" });
const question = (page: Page) => page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
const onDashboard = (url: URL) => url.pathname === "/";

// Save is disabled both while a save is in flight and once it has finished; only the
// second means the form is clean.
async function expectSaved(save: Locator) {
  await expect(save).toBeDisabled();
  await expect(save.locator(".animate-spin")).toHaveCount(0);
}

const priorityArea = (page: Page) => modal(page).getByRole("region", { name: "Priority", exact: true });
const mediumLabel = (page: Page) =>
  modal(page).getByRole("group", { name: "Priority labels" }).getByLabel("Level 2", { exact: true });

async function pick(page: Page, name: string, option: string) {
  await page.getByRole("combobox", { name, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await expect(page.getByRole("option")).toHaveCount(0);
}

test.describe("preferences as a modal", () => {
  test.beforeAll(async ({ baseURL }) => {
    await ensureAdmin(baseURL!);
    member = await seedUser(baseURL!, {
      email: "modal@example.com",
      username: "modalme",
      name: "Modal Me",
    });
  });

  test("each widget's settings link opens its own section over the dashboard", async ({ page }) => {
    await signIn(page);

    for (const [widget, path, title] of [
      ["Calendar", "/preferences/calendar", "Calendar"],
      ["Today", "/preferences/today", "Today"],
      ["Tasks", "/preferences/tasks", "Tasks"],
      ["Reminders", "/preferences/reminders", "Reminders"],
    ]) {
      await page.getByRole("link", { name: `${widget} settings` }).click();

      await expect(modal(page)).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(modal(page).getByRole("heading", { name: title, level: 2 })).toBeVisible();
      // The dashboard is still there underneath, not replaced.
      await expect(page.getByLabel("New task", { exact: true })).toBeAttached();

      await modal(page).getByRole("button", { name: "Close" }).click();
      await expect(modal(page)).toHaveCount(0);
      await expect(page).toHaveURL(onDashboard);
    }

    // A widget with no settings page gets no link.
    await expect(page.getByRole("link", { name: "Quick Capture settings" })).toHaveCount(0);
  });

  test("the profile menu opens it too, to the first section", async ({ page }) => {
    await signIn(page);
    await page.getByRole("button").filter({ has: page.locator("[data-slot=avatar]") }).click();
    await page.getByRole("menuitem", { name: "App Preferences" }).click();

    await expect(modal(page)).toBeVisible();
    await expect(page).toHaveURL(/\/preferences$/);
    await expect(modal(page).getByRole("heading", { name: "General", level: 2 })).toBeVisible();
  });

  test("covers 80% of the screen, whatever its size", async ({ page }) => {
    await signIn(page);

    for (const [width, height] of [
      [1400, 900],
      [1000, 700],
      [1800, 1000],
    ]) {
      await page.setViewportSize({ width, height });
      await page.getByRole("link", { name: "Tasks settings" }).click();
      await expect(modal(page)).toBeVisible();

      // Wait out the open animation, then measure.
      await expect
        .poll(async () => Math.round((await modal(page).boundingBox())!.width), { message: `${width}x${height}` })
        .toBeGreaterThanOrEqual(Math.round(width * 0.8) - 2);
      const box = (await modal(page).boundingBox())!;
      expect(Math.abs(box.width - width * 0.8), `width at ${width}x${height}`).toBeLessThanOrEqual(2);
      expect(Math.abs(box.height - height * 0.8), `height at ${width}x${height}`).toBeLessThanOrEqual(2);
      // Centred, with 10% margin all round.
      expect(Math.abs(box.x - width * 0.1)).toBeLessThanOrEqual(2);
      expect(Math.abs(box.y - height * 0.1)).toBeLessThanOrEqual(2);

      await modal(page).getByRole("button", { name: "Close" }).click();
      await expect(modal(page)).toHaveCount(0);
    }
  });

  test("closes with the X, with Escape, or by clicking outside, back to where it was opened", async ({ page }) => {
    await signIn(page);
    await page.setViewportSize({ width: 1400, height: 900 });

    const open = async () => {
      await page.getByRole("link", { name: "Calendar settings" }).click();
      await expect(modal(page)).toBeVisible();
    };

    await open();
    await modal(page).getByRole("button", { name: "Close" }).click();
    await expect(modal(page)).toHaveCount(0);
    await expect(page).toHaveURL(onDashboard);

    await open();
    await page.keyboard.press("Escape");
    await expect(modal(page)).toHaveCount(0);
    await expect(page).toHaveURL(onDashboard);

    await open();
    await page.mouse.click(10, 10); // on the dimmed page, outside the modal
    await expect(modal(page)).toHaveCount(0);
    await expect(page).toHaveURL(onDashboard);

    // Nothing was unsaved, so it never asked.
    await expect(question(page)).toHaveCount(0);
    await expect(page.getByLabel("New task", { exact: true })).toBeVisible();
  });

  test("moving between sections stays in the modal, and one close still returns to the dashboard", async ({ page }) => {
    await signIn(page);
    await page.getByRole("link", { name: "Tasks settings" }).click();
    const nav = modal(page).getByRole("navigation", { name: "Preferences" });

    for (const [link, path, title] of [
      ["Calendar", /\/preferences\/calendar$/, "Calendar"],
      ["Today", /\/preferences\/today$/, "Today"],
      ["General", /\/preferences$/, "General"],
      ["Reminders", /\/preferences\/reminders$/, "Reminders"],
    ] as const) {
      await nav.getByRole("link", { name: link }).click();
      await expect(page).toHaveURL(path);
      await expect(modal(page).getByRole("heading", { name: title, level: 2 })).toBeVisible();
      await expect(nav.getByRole("link", { name: link })).toHaveAttribute("aria-current", "page");
      await expect(page.getByLabel("New task", { exact: true })).toBeAttached(); // never left the dashboard
    }

    // Several moves later, a single close is still all it takes.
    await page.keyboard.press("Escape");
    await expect(modal(page)).toHaveCount(0);
    await expect(page).toHaveURL(onDashboard);
  });

  test("opened directly, or refreshed, it is the full page, not a modal", async ({ page }) => {
    await signIn(page);

    await page.goto("/preferences/tasks");
    await expect(page.getByRole("heading", { name: "Preferences", level: 1 })).toBeVisible();
    await expect(modal(page)).toHaveCount(0);
    await expect(page.getByLabel("New task", { exact: true })).toHaveCount(0); // no dashboard under it

    // Open as a modal, then refresh: the same address now renders as the page.
    await page.goto("/");
    await page.getByRole("link", { name: "Reminders settings" }).click();
    await expect(modal(page)).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Preferences", level: 1 })).toBeVisible();
    await expect(modal(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/preferences\/reminders$/);
  });

  test("a change made in the modal shows on the dashboard behind it", async ({ page }) => {
    await signIn(page);

    // A task, which gets the second priority level by default (labelled "Medium"). Its urgency chip
    // also says "Medium", so the priority chip is found by its title.
    const quick = page.getByLabel("New task", { exact: true });
    await quick.fill("Behind the modal");
    await page.locator("form").filter({ has: quick }).getByRole("button", { name: "Add" }).click();
    // A CSS locator, not getByRole: while the modal is open the page behind it is hidden from the
    // accessibility tree (that's what makes it a proper modal), and role queries can't see it.
    const row = page.locator("li").filter({ hasText: "Behind the modal" });
    await expect(row.getByTitle("Priority: Medium")).toBeVisible();

    await page.getByRole("link", { name: "Tasks settings" }).click();
    await mediumLabel(page).fill("Normal");
    await priorityArea(page).getByRole("button", { name: "Save priority labels" }).click();
    await expect(page.getByText("Priority labels saved.")).toBeVisible();
    await expectSaved(priorityArea(page).getByRole("button", { name: "Save priority labels" }));

    // The widget behind the (still open) modal has already picked it up.
    await expect(row.getByTitle("Priority: Normal")).toBeAttached();
    await page.keyboard.press("Escape");
    await expect(row.getByTitle("Priority: Normal")).toBeVisible();
    await expect(row.getByTitle("Priority: Medium")).toHaveCount(0);

    // Put it back for the other specs.
    await page.getByRole("link", { name: "Tasks settings" }).click();
    await priorityArea(page).getByRole("button", { name: "Revert to default" }).click();
    await priorityArea(page).getByRole("button", { name: "Save priority labels" }).click();
    await expectSaved(priorityArea(page).getByRole("button", { name: "Save priority labels" }));
    await page.keyboard.press("Escape");
    await expect(row.getByTitle("Priority: Medium")).toBeVisible();
  });

  test("the calendar and Today behind it pick up an option changed in the modal", async ({ page }) => {
    await signIn(page);
    const header = page.locator(".grid.grid-cols-7.border-b > div");
    await expect(header).toHaveText(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);

    await page.getByRole("link", { name: "Calendar settings" }).click();
    await pick(page, "First day of the week", "Sunday");
    await expect(page.getByText("Preference saved.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(modal(page)).toHaveCount(0);
    await expect(header).toHaveText(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);

    await page.getByRole("link", { name: "Calendar settings" }).click();
    await pick(page, "First day of the week", "Monday");
    await expect(page.getByText("Preference saved.").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(header).toHaveText(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
  });

  test.describe("unsaved changes", () => {
    test("closing asks first; keep editing stays put, discard throws the edit away", async ({ page }) => {
      await signIn(page);
      await page.setViewportSize({ width: 1400, height: 900 });
      await page.getByRole("link", { name: "Tasks settings" }).click();
      await expect(mediumLabel(page)).toHaveValue("Medium");
      await mediumLabel(page).fill("Edited, not saved");

      // The X asks...
      await modal(page).getByRole("button", { name: "Close" }).click();
      await expect(question(page)).toBeVisible();
      await expect(page).toHaveURL(/\/preferences\/tasks$/); // nothing has closed yet

      // ...and "Keep editing" leaves everything exactly as it was.
      await question(page).getByRole("button", { name: "Keep editing" }).click();
      await expect(question(page)).toHaveCount(0);
      await expect(modal(page)).toBeVisible();
      await expect(mediumLabel(page)).toHaveValue("Edited, not saved");

      // Escape asks too, as does clicking outside.
      await page.keyboard.press("Escape");
      await expect(question(page)).toBeVisible();
      await question(page).getByRole("button", { name: "Keep editing" }).click();
      await expect(question(page)).toHaveCount(0);

      await page.mouse.click(10, 10);
      await expect(question(page)).toBeVisible();
      await expect(modal(page)).toHaveCount(0); // hidden behind the question, still open underneath
      await expect(page).toHaveURL(/\/preferences\/tasks$/);

      // Discard: closes, back on the dashboard, and the edit is gone.
      await question(page).getByRole("button", { name: "Discard changes" }).click();
      await expect(question(page)).toHaveCount(0);
      await expect(page).toHaveURL(onDashboard);
      await page.getByRole("link", { name: "Tasks settings" }).click();
      await expect(mediumLabel(page)).toHaveValue("Medium");
    });

    test("moving to another section asks too", async ({ page }) => {
      await signIn(page);
      await page.getByRole("link", { name: "Tasks settings" }).click();
      const nav = modal(page).getByRole("navigation", { name: "Preferences" });
      await mediumLabel(page).fill("Edited, not saved");

      await nav.getByRole("link", { name: "Calendar" }).click();
      await expect(question(page)).toBeVisible();
      await question(page).getByRole("button", { name: "Keep editing" }).click();
      await expect(page).toHaveURL(/\/preferences\/tasks$/);
      await expect(mediumLabel(page)).toHaveValue("Edited, not saved");

      await nav.getByRole("link", { name: "Calendar" }).click();
      await question(page).getByRole("button", { name: "Discard changes" }).click();
      await expect(page).toHaveURL(/\/preferences\/calendar$/);
      await expect(modal(page).getByRole("heading", { name: "Calendar", level: 2 })).toBeVisible();

      // The edit really was dropped, not just hidden.
      await nav.getByRole("link", { name: "Tasks" }).click();
      await expect(mediumLabel(page)).toHaveValue("Medium");
      await expect(question(page)).toHaveCount(0); // and now there is nothing to ask about
    });

    test("types that are added, renamed or deleted but not saved count as unsaved", async ({ page }) => {
      await signIn(page);
      await page.getByRole("link", { name: "Tasks settings" }).click();
      const types = modal(page).getByRole("region", { name: "Types", exact: true });
      const first = types.getByRole("textbox", { name: "Type 1", exact: true });
      const save = types.getByRole("button", { name: "Save types" });
      const close = modal(page).getByRole("button", { name: "Close" });

      await types.getByRole("button", { name: "Add type" }).click();
      await first.fill("Draft");
      await close.click();
      await expect(question(page)).toBeVisible();
      await question(page).getByRole("button", { name: "Discard changes" }).click();
      await expect(page).toHaveURL(onDashboard);

      // The draft is gone when it reopens.
      await page.getByRole("link", { name: "Tasks settings" }).click();
      await expect(types.getByText("You have no types yet.")).toBeVisible();

      // Renaming a saved type counts as well.
      await types.getByRole("button", { name: "Add type" }).click();
      await first.fill("Modal-type");
      await save.click();
      await expect(page.getByText("Types saved.")).toBeVisible();
      await expectSaved(save);
      await first.fill("Changed");
      await close.click();
      await expect(question(page)).toBeVisible();
      await question(page).getByRole("button", { name: "Keep editing" }).click();
      await expect(first).toHaveValue("Changed");

      // So does taking one out.
      await types.getByRole("button", { name: "Undo changes" }).click();
      await expect(first).toHaveValue("Modal-type");
      await types.getByRole("button", { name: "Delete type Modal-type" }).click();
      await close.click();
      await expect(question(page)).toBeVisible();
      await question(page).getByRole("button", { name: "Keep editing" }).click();

      // Undoing the change means closing is free.
      await types.getByRole("button", { name: "Undo changes" }).click();
      await close.click();
      await expect(question(page)).toHaveCount(0);
      await expect(page).toHaveURL(onDashboard);

      // Clean up the type this made.
      await page.getByRole("link", { name: "Tasks settings" }).click();
      await types.getByRole("button", { name: "Delete type Modal-type" }).click();
      await save.click();
      await expectSaved(save);
      await expect(types.getByText("You have no types yet.")).toBeVisible();
    });

    test("saved edits are not 'unsaved': closing does not ask", async ({ page }) => {
      await signIn(page);
      await page.getByRole("link", { name: "Tasks settings" }).click();
      await mediumLabel(page).fill("Normal");
      await priorityArea(page).getByRole("button", { name: "Save priority labels" }).click();
      await expect(page.getByText("Priority labels saved.")).toBeVisible();
      await expectSaved(priorityArea(page).getByRole("button", { name: "Save priority labels" }));

      await modal(page).getByRole("button", { name: "Close" }).click();
      await expect(question(page)).toHaveCount(0);
      await expect(page).toHaveURL(onDashboard);

      // Undo it, then change it back by hand: equal to what's saved again means nothing to lose.
      await page.getByRole("link", { name: "Tasks settings" }).click();
      await mediumLabel(page).fill("Medium");
      await priorityArea(page).getByRole("button", { name: "Save priority labels" }).click();
      await expectSaved(priorityArea(page).getByRole("button", { name: "Save priority labels" }));
      await mediumLabel(page).fill("Something else");
      await mediumLabel(page).fill("Medium"); // typed back to what is saved
      await modal(page).getByRole("button", { name: "Close" }).click();
      await expect(question(page)).toHaveCount(0);
      await expect(page).toHaveURL(onDashboard);
    });

    test("reloading or leaving the tab with unsaved edits triggers the browser's own warning", async ({ page }) => {
      await signIn(page);
      await page.getByRole("link", { name: "Tasks settings" }).click();
      await expect(page).toHaveURL(/\/preferences\/tasks$/); // opened, so the reload below is of this page

      // Clean: a reload goes straight through, no prompt.
      const seen: string[] = [];
      page.on("dialog", (dialog) => {
        seen.push(dialog.type());
        void dialog.accept();
      });
      await page.reload();
      expect(seen).toEqual([]);
      await expect(page.getByRole("heading", { name: "Preferences", level: 1 })).toBeVisible(); // now the full page

      // Dirty: the browser is asked to confirm. (It needs the page to have been interacted with.)
      await page.getByLabel("Level 2", { exact: true }).first().fill("Edited, not saved");
      await page.reload();
      expect(seen).toEqual(["beforeunload"]);
    });
  });
});
