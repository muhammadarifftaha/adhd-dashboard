import { createECDH, randomBytes } from "node:crypto";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { ensureAdmin, resetCalendarPreferences, seedUser } from "./helpers";

let member: { username: string; email: string; password: string };

async function signIn(page: Page) {
  await page.goto("/auth/sign-in");
  await page.fill("#username", member.username);
  await page.fill("#password", member.password);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth"), {
    timeout: 30_000,
  });
}

// The pickers are shadcn Selects (a combobox button + a listbox in a portal).
async function pick(page: Page, name: string, option: string) {
  await page.getByRole("combobox", { name, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  // Wait for the list to finish closing, so the next picker can't find this one's options.
  await expect(page.getByRole("option")).toHaveCount(0);
}

const heading = (page: Page) => page.getByRole("heading", { name: "Preferences", level: 1 });

// Save is disabled both while a save is in flight and once it has finished; only the
// second means it is safe to reload.
async function expectSaved(save: Locator) {
  await expect(save).toBeDisabled();
  await expect(save.locator(".animate-spin")).toHaveCount(0);
}

test.describe("preferences page", () => {
  test.beforeAll(async ({ baseURL }) => {
    await ensureAdmin(baseURL!);
    member = await seedUser(baseURL!, {
      email: "prefs@example.com",
      username: "prefsme",
      name: "Prefs Me",
    });
  });

  test("is reachable from the profile menu, and only when signed in", async ({ page, browser, baseURL }) => {
    // Signed out, the auth gate sends you to sign in.
    const anonymous = await (await browser.newContext()).newPage();
    await anonymous.goto(`${baseURL}/preferences/tasks`);
    await expect(anonymous).toHaveURL(/\/auth\/sign-in/);
    await anonymous.close();

    await signIn(page);
    await page.getByRole("button").filter({ has: page.locator("[data-slot=avatar]") }).click();
    await page.getByRole("menuitem", { name: "App Preferences" }).click();

    // From inside the app it opens as a modal over the dashboard, at /preferences.
    await expect(page).toHaveURL(/\/preferences$/);
    await expect(page.getByRole("dialog", { name: "Preferences" })).toBeVisible();
    await expect(page.getByLabel("New task", { exact: true })).toBeVisible(); // the dashboard is still there
  });

  test("shows navigation on the left and the selected section on the right", async ({ page }) => {
    await signIn(page);
    await page.goto("/preferences");
    await expect(page).toHaveURL(/\/preferences$/); // stays put: nothing redirects it

    const nav = page.getByRole("navigation", { name: "Preferences" });
    const links = nav.getByRole("link");
    await expect(links).toHaveText(["General", "Tasks", "Calendar", "Today", "Reminders"]);

    // Side by side on a desktop screen: the nav is left of the page content.
    const navBox = (await nav.boundingBox())!;
    const contentBox = (await page.getByRole("heading", { name: "General", level: 2 }).boundingBox())!;
    expect(navBox.x + navBox.width).toBeLessThanOrEqual(contentBox.x);

    // General: its own cards, and none of the other sections'.
    await expect(nav.getByRole("link", { name: "General" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByText("Appearance", { exact: true })).toBeVisible();
    await expect(page.getByText("Dashboard", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("region", { name: "Priority", exact: true })).toHaveCount(0);

    // Moving between sections swaps the right-hand side and the highlight.
    await nav.getByRole("link", { name: "Tasks" }).click();
    await expect(page).toHaveURL(/\/preferences\/tasks$/);
    await expect(page.getByRole("heading", { name: "Tasks", level: 2 })).toBeVisible();
    await expect(page.getByRole("region", { name: "Priority", exact: true })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Tasks" })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("link", { name: "General" })).not.toHaveAttribute("aria-current", "page");
    await expect(page.getByText("Appearance", { exact: true })).toHaveCount(0);

    await nav.getByRole("link", { name: "Reminders" }).click();
    await expect(page).toHaveURL(/\/preferences\/reminders$/);
    await expect(page.getByRole("heading", { name: "Reminders", level: 2 })).toBeVisible();
    await expect(page.getByRole("region", { name: "Push notifications", exact: true })).toBeVisible();
    await expect(heading(page)).toBeVisible(); // the page title stays put
  });

  test("opens each section straight from its URL, and 404s anything else", async ({ page }) => {
    await signIn(page);

    // Each of these is a full page load, which is where a parallel route with a
    // missing fallback would 404.
    for (const [path, title] of [
      ["/preferences", "General"],
      ["/preferences/tasks", "Tasks"],
      ["/preferences/calendar", "Calendar"],
      ["/preferences/today", "Today"],
      ["/preferences/reminders", "Reminders"],
    ]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      await expect(page.getByRole("heading", { name: title, level: 2 })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Preferences" })).toBeVisible();
    }

    // General is /preferences: it has no second address.
    for (const path of ["/preferences/general", "/preferences/nonsense", "/preferences/tasks/extra"]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(404);
    }
  });

  test("has a button back to the dashboard on every section", async ({ page }) => {
    await signIn(page);

    for (const path of [
      "/preferences",
      "/preferences/tasks",
      "/preferences/calendar",
      "/preferences/today",
      "/preferences/reminders",
    ]) {
      await page.goto(path);
      const back = page.getByRole("link", { name: "Back to dashboard" });
      await expect(back).toBeVisible();
      await expect(back).toHaveAttribute("href", "/");

      await back.click();
      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByLabel("New task", { exact: true })).toBeVisible({ timeout: 30_000 });
    }
  });

  test("keeps the right page through a reload and back/forward", async ({ page }) => {
    await signIn(page);
    await page.goto("/preferences");
    const nav = page.getByRole("navigation", { name: "Preferences" });
    const title = (name: string) => page.getByRole("heading", { name, level: 2 });

    // Soft navigation (no page load), then a reload on the new address.
    await nav.getByRole("link", { name: "Calendar" }).click();
    await expect(page).toHaveURL(/\/preferences\/calendar$/);
    await expect(title("Calendar")).toBeVisible();
    await page.reload();
    await expect(title("Calendar")).toBeVisible();
    await expect(nav.getByRole("link", { name: "Calendar" })).toHaveAttribute("aria-current", "page");

    await nav.getByRole("link", { name: "Today" }).click();
    await expect(title("Today")).toBeVisible();

    // Back and forward restore each page, including the index at /preferences.
    await page.goBack();
    await expect(page).toHaveURL(/\/preferences\/calendar$/);
    await expect(title("Calendar")).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/preferences$/);
    await expect(title("General")).toBeVisible();
    await expect(nav.getByRole("link", { name: "General" })).toHaveAttribute("aria-current", "page");
    await page.goForward();
    await expect(title("Calendar")).toBeVisible();
  });

  test("switches the theme and remembers it after a reload", async ({ page }) => {
    await signIn(page);
    await page.goto("/preferences");
    await expect(heading(page)).toBeVisible();

    const html = page.locator("html");
    await page.getByRole("radio", { name: /Dark/ }).click();
    await expect(html).toHaveClass(/dark/);

    await page.reload();
    await expect(heading(page)).toBeVisible();
    await expect(page.getByRole("radio", { name: /Dark/ })).toBeChecked();
    await expect(html).toHaveClass(/dark/);

    await page.getByRole("radio", { name: /Light/ }).click();
    await expect(html).not.toHaveClass(/dark/);
    await expect(page.getByRole("radio", { name: /Light/ })).toBeChecked();
  });

  test("relabels task levels here and the dashboard shows the new labels", async ({ page }) => {
    await signIn(page);

    // Give the dashboard a task at the top priority level.
    const quick = page.getByLabel("New task", { exact: true });
    await expect(quick).toBeVisible({ timeout: 30_000 });
    await quick.fill("Prefs task");
    await page.locator("form").filter({ has: quick }).getByRole("button", { name: "Add" }).click();
    await page.getByRole("button", { name: "Edit task: Prefs task" }).click();
    await page.getByRole("combobox", { name: "Priority", exact: true }).click();
    await page.getByRole("option", { name: "High", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0); // saved, so safe to navigate away

    await page.goto("/preferences/tasks");
    await expect(heading(page)).toBeVisible();
    await page.getByRole("group", { name: "Priority labels" }).getByLabel("Level 3", { exact: true }).fill("Mission critical");
    await page.getByRole("button", { name: "Save priority labels" }).click();
    await expect(page.getByText("Priority labels saved.")).toBeVisible();

    await page.goto("/");
    await expect(
      page.getByRole("listitem").filter({ hasText: "Prefs task" }).getByText("Mission critical"),
    ).toBeVisible({ timeout: 30_000 });

    // The type and tag lists are managed here too.
    await page.getByRole("button", { name: "Edit task: Prefs task" }).click();
    await page.getByLabel("Type", { exact: true }).fill("Prefs-type");
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.goto("/preferences/tasks");
    await expect(page.getByRole("button", { name: "Delete type Prefs-type" })).toBeVisible();
    await page.getByRole("button", { name: "Delete type Prefs-type" }).click();
    await page.getByRole("button", { name: "Save types" }).click();
    await expect(page.getByText("Types saved.")).toBeVisible();

    // Put the defaults back for the other specs.
    await page.getByRole("region", { name: "Priority", exact: true }).getByRole("button", { name: "Revert to default" }).click();
    await page.getByRole("button", { name: "Save priority labels" }).click();
    await expect(page.getByText("Priority labels saved.").first()).toBeVisible();
  });

  test("builds every section the same way: titled areas, never cards", async ({ page }) => {
    await signIn(page);

    const sections: Array<[string, string[]]> = [
      ["/preferences", ["Appearance", "Clock", "Dashboard"]],
      ["/preferences/tasks", ["Priority", "Urgency", "Types", "Tags"]],
      ["/preferences/calendar", ["First day of the week", "Default event length"]],
      ["/preferences/today", ["Snap interval"]],
      ["/preferences/reminders", ["Push notifications", "Desktop alerts"]],
    ];

    for (const [path, titles] of sections) {
      await page.goto(path);
      await expect(heading(page)).toBeVisible();

      // No card anywhere on the page.
      await expect(page.locator("[data-slot=card]"), path).toHaveCount(0);

      // Exactly these areas, in this order, each a labelled region with a level-3 heading.
      await expect(page.locator("main section[aria-labelledby] h3"), path).toHaveText(titles);
      for (const title of titles) {
        const area = page.getByRole("region", { name: title, exact: true });
        await expect(area, `${path}: ${title}`).toBeVisible();
        await expect(area.getByRole("heading", { name: title, level: 3 })).toBeVisible();
      }
    }
  });

  test("lays the Tasks page out as four separate areas, not a card", async ({ page }) => {
    await signIn(page);
    await page.goto("/preferences/tasks");
    await expect(page.getByRole("heading", { name: "Tasks", level: 2 })).toBeVisible();

    // No card, and one titled area each for Priority, Urgency, Types and Tags.
    await expect(page.locator("[data-slot=card]")).toHaveCount(0);
    for (const title of ["Priority", "Urgency", "Types", "Tags"]) {
      const area = page.getByRole("region", { name: title, exact: true });
      await expect(area).toBeVisible();
      await expect(area.getByRole("heading", { name: title, level: 3 })).toBeVisible();
    }

    // "Revert to default" is on the heading's own line, at the far end; nothing is left at the bottom.
    for (const title of ["Priority", "Urgency"]) {
      const area = page.getByRole("region", { name: title, exact: true });
      const headingBox = (await area.getByRole("heading", { name: title, level: 3 }).boundingBox())!;
      const revert = area.getByRole("button", { name: "Revert to default" });
      const revertBox = (await revert.boundingBox())!;
      expect(revertBox.y, `${title}: same line as the heading`).toBeLessThan(headingBox.y + headingBox.height);
      expect(revertBox.y + revertBox.height, `${title}: same line as the heading`).toBeGreaterThan(headingBox.y);
      expect(revertBox.x, `${title}: at the far end`).toBeGreaterThan(headingBox.x + headingBox.width);
      // ...and it is above the inputs, not below them.
      const firstInput = (await area.getByLabel("Level 1 (lowest)", { exact: true }).boundingBox())!;
      expect(revertBox.y).toBeLessThan(firstInput.y);
    }
    await expect(page.getByRole("button", { name: /^Reset .* labels$/ })).toHaveCount(0);

    // Each scale is a labelled group of four inputs, each with a visible caption tied to it.
    const captions = ["Level 1 (lowest)", "Level 2", "Level 3", "Level 4 (highest)"];
    for (const scale of ["Priority", "Urgency"]) {
      const group = page.getByRole("group", { name: `${scale} labels` });
      await expect(group.locator("label")).toHaveText(captions);
      for (const caption of captions) {
        await expect(group.getByLabel(caption, { exact: true })).toBeVisible();
      }
    }

    // They are called labels, never names.
    await expect(page.getByText(/\bnames?\b/i)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /names?\b/i })).toHaveCount(0);

    // The new top levels.
    await expect(page.getByRole("group", { name: "Priority labels" }).getByLabel("Level 4 (highest)", { exact: true })).toHaveValue("Maximum");
    await expect(page.getByRole("group", { name: "Urgency labels" }).getByLabel("Level 4 (highest)", { exact: true })).toHaveValue("Urgent");
    await expect(page.getByRole("group", { name: "Urgency labels" }).getByLabel("Level 1 (lowest)", { exact: true })).toHaveValue("Low");
  });

  test("saves Priority and Urgency separately", async ({ page }) => {
    await signIn(page);
    await page.goto("/preferences/tasks");
    await expect(page.getByRole("group", { name: "Urgency labels" }).getByLabel("Level 4 (highest)", { exact: true })).toBeVisible();

    // Edit both, but save only urgency: priority must not change.
    await page.getByRole("group", { name: "Priority labels" }).getByLabel("Level 4 (highest)", { exact: true }).fill("Do not save me");
    await page.getByRole("group", { name: "Urgency labels" }).getByLabel("Level 4 (highest)", { exact: true }).fill("Right now");
    await page.getByRole("button", { name: "Save urgency labels" }).click();
    await expect(page.getByText("Urgency labels saved.")).toBeVisible();

    await page.reload();
    await expect(page.getByRole("group", { name: "Urgency labels" }).getByLabel("Level 4 (highest)", { exact: true })).toHaveValue("Right now");
    await expect(page.getByRole("group", { name: "Priority labels" }).getByLabel("Level 4 (highest)", { exact: true })).toHaveValue("Maximum");

    // Duplicate names are refused, with the message inside that area.
    await page.getByRole("group", { name: "Urgency labels" }).getByLabel("Level 1 (lowest)", { exact: true }).fill("right now");
    await page.getByRole("button", { name: "Save urgency labels" }).click();
    await expect(
      page.getByRole("region", { name: "Urgency", exact: true }).getByRole("alert"),
    ).toHaveText("Each level needs a different label");

    // Put the defaults back.
    await page.reload();
    await page.getByRole("region", { name: "Urgency", exact: true }).getByRole("button", { name: "Revert to default" }).click();
    await page.getByRole("button", { name: "Save urgency labels" }).click();
    await expect(page.getByText("Urgency labels saved.").first()).toBeVisible();
  });

  test("resets the dashboard layout after asking for confirmation", async ({ page }) => {
    await signIn(page);
    await expect(page.getByLabel("New task", { exact: true })).toBeVisible({ timeout: 30_000 });

    // Pixel positions shift a little with the page's scrollbar, so judge the layout
    // by how two cards relate: by default Reminders sits right of Tasks, on its row.
    const cardBox = (title: string) =>
      page
        .locator(".react-grid-item")
        .filter({ has: page.getByText(title, { exact: true }) })
        .first()
        .boundingBox();
    const isDefaultArrangement = async () => {
      const [tasks, reminders] = [(await cardBox("Tasks"))!, (await cardBox("Reminders"))!];
      return reminders.x >= tasks.x + tasks.width - 4 && Math.abs(reminders.y - tasks.y) <= 4;
    };
    await expect.poll(isDefaultArrangement).toBe(true);

    // Rearrange: drag the Reminders card well away (left, onto the Tasks column).
    const card = page
      .locator(".react-grid-item")
      .filter({ has: page.getByText("Reminders", { exact: true }) })
      .first();
    const h = (await card.locator(".drag-handle").first().boundingBox())!;
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x - 500, h.y + 250, { steps: 15 });
    await page.mouse.up();
    await expect.poll(isDefaultArrangement).toBe(false);
    // Give the debounced save time to land before leaving.
    await page.waitForTimeout(1500);

    await page.reload();
    await expect(page.getByLabel("New task", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect.poll(isDefaultArrangement).toBe(false); // the arrangement was saved

    await page.goto("/preferences");
    await page.getByRole("button", { name: "Reset dashboard layout" }).click();
    // Asks first, and cancelling changes nothing.
    await expect(page.getByText("Reset the layout?")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText("Reset the layout?")).toHaveCount(0);

    await page.getByRole("button", { name: "Reset dashboard layout" }).click();
    await page.getByRole("button", { name: "Yes, reset" }).click();
    await expect(page.getByText("Dashboard layout reset.")).toBeVisible();

    await page.goto("/");
    await expect(page.getByLabel("New task", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect.poll(isDefaultArrangement).toBe(true);
  });

  test("turns push on and off for this device", async ({ page }) => {
    // Same approach as the push spec: stub only the browser's subscribe call, keep
    // the page, server actions and database real.
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const sub = {
      endpoint: `https://fcm.googleapis.com/fcm/send/prefs-${Date.now()}`,
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    };
    await page.addInitScript((s) => {
      class FakeNotification {
        static permission: NotificationPermission = "default";
        static async requestPermission() {
          FakeNotification.permission = "granted";
          return "granted" as const;
        }
        close() {}
      }
      Object.defineProperty(window, "Notification", { value: FakeNotification, configurable: true, writable: true });

      let current: unknown = null;
      PushManager.prototype.subscribe = async function (options?: PushSubscriptionOptionsInit) {
        current = {
          endpoint: s.endpoint,
          options: { applicationServerKey: options?.applicationServerKey ?? null },
          toJSON: () => ({ endpoint: s.endpoint, expirationTime: null, keys: { p256dh: s.p256dh, auth: s.auth } }),
          unsubscribe: async () => {
            current = null;
            return true;
          },
        };
        return current as PushSubscription;
      };
      PushManager.prototype.getSubscription = async () => current as PushSubscription | null;
    }, sub);

    await signIn(page);
    await page.goto("/preferences/reminders");
    await expect(heading(page)).toBeVisible();

    const card = page.getByRole("region", { name: "Push notifications", exact: true });
    await expect(card.getByText("Get alerts even when this tab is closed.")).toBeVisible();
    await card.getByRole("button", { name: "Enable" }).click();
    await expect(card.getByText(/On for this device/)).toBeVisible();
    await card.getByRole("button", { name: "Turn off" }).click();
    await expect(card.getByText("Get alerts even when this tab is closed.")).toBeVisible();
  });

  test("keeps the label buttons disabled until there is something to save", async ({ page }) => {
    await signIn(page);
    await page.goto("/preferences/tasks");

    const group = page.getByRole("group", { name: "Priority labels" });
    const level2 = group.getByLabel("Level 2", { exact: true });
    const save = page.getByRole("button", { name: "Save priority labels" });
    const reset = page.getByRole("region", { name: "Priority", exact: true }).getByRole("button", { name: "Revert to default" });
    await expect(level2).toHaveValue("Medium");

    // Nothing changed yet: nothing to save, and nothing to reset (they are the defaults).
    await expect(save).toBeDisabled();
    await expect(reset).toBeDisabled();
    await expect(page.getByRole("button", { name: "Save urgency labels" })).toBeDisabled();

    // Change one: Save and Reset both become available...
    await level2.fill("Normal");
    await expect(save).toBeEnabled();
    await expect(reset).toBeEnabled();
    // ...and only that scale's Save; urgency is untouched.
    await expect(page.getByRole("button", { name: "Save urgency labels" })).toBeDisabled();

    // Putting it back means there is nothing to save again.
    await level2.fill("Medium");
    await expect(save).toBeDisabled();

    // Save a real change: the button goes quiet again, and it persists.
    await level2.fill("Normal");
    await save.click();
    await expect(page.getByText("Priority labels saved.")).toBeVisible();
    await expect(save).toBeDisabled();
    await page.reload();
    await expect(level2).toHaveValue("Normal");
    await expect(save).toBeDisabled();
    await expect(reset).toBeEnabled(); // no longer the defaults

    // Reset puts the defaults back in the form, which then has something to save.
    await reset.click();
    await expect(level2).toHaveValue("Medium");
    await expect(reset).toBeDisabled();
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.getByText("Priority labels saved.").first()).toBeVisible();
    await expect(save).toBeDisabled();
  });

  test("checks the labels before saving, and says why not", async ({ page }) => {
    await signIn(page);
    await page.goto("/preferences/tasks");
    const group = page.getByRole("group", { name: "Priority labels" });
    const area = page.getByRole("region", { name: "Priority", exact: true });
    const save = page.getByRole("button", { name: "Save priority labels" });

    // An empty label is caught in the form, before anything is sent.
    await group.getByLabel("Level 1 (lowest)", { exact: true }).fill("   ");
    await save.click();
    await expect(area.getByRole("alert")).toHaveText("Labels can't be empty");

    // So is a clash between two labels, whatever the case.
    await group.getByLabel("Level 1 (lowest)", { exact: true }).fill("medium");
    await save.click();
    await expect(area.getByRole("alert")).toHaveText("Each level needs a different label");

    // Fixing it clears the message and lets it save.
    await group.getByLabel("Level 1 (lowest)", { exact: true }).fill("Minimal");
    await expect(area.getByRole("alert")).toHaveCount(0);
    await save.click();
    await expect(page.getByText("Priority labels saved.")).toBeVisible();

    await page.getByRole("region", { name: "Priority", exact: true }).getByRole("button", { name: "Revert to default" }).click();
    await save.click();
    await expect(page.getByText("Priority labels saved.").first()).toBeVisible();
  });

  test("adds, renames and deletes types as one list, without needing a task", async ({ page }) => {
    await signIn(page);
    await page.goto("/preferences/tasks");
    const area = page.getByRole("region", { name: "Types", exact: true });
    const box = (n: number) => area.getByRole("textbox", { name: `Type ${n}`, exact: true });
    const add = area.getByRole("button", { name: "Add type" });
    const save = area.getByRole("button", { name: "Save types" });
    const undo = area.getByRole("button", { name: "Undo changes" });

    // Nothing to save or undo until something changes.
    await expect(area.getByText("You have no types yet.")).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(undo).toBeDisabled();

    // A new row is ready to type in. Taking it out again leaves nothing to save.
    await add.click();
    await expect(box(1)).toBeFocused();
    await expect(save).toBeEnabled();
    await area.getByRole("button", { name: "Delete type 1" }).click();
    await expect(area.getByText("You have no types yet.")).toBeVisible();
    await expect(save).toBeDisabled();

    // Several rows are saved in one go, and come back in order. Enter saves too.
    await add.click();
    await box(1).fill("Home-e2e");
    await add.click();
    await box(2).fill("Errands");
    await box(2).press("Enter");
    await expect(page.getByText("Types saved.")).toBeVisible();
    await expect(box(1)).toHaveValue("Errands");
    await expect(box(2)).toHaveValue("Home-e2e");
    await expectSaved(save);

    // Saving again straight away changes the new rows rather than adding them twice.
    await box(1).fill("Errand");
    await save.click();
    await expectSaved(save);
    await page.reload();
    await expect(box(1)).toHaveValue("Errand");
    await expect(area.getByRole("textbox")).toHaveCount(2);

    // A repeat (any case) or a blank is refused on its own row, and changing it clears the message.
    await add.click();
    await box(3).fill("errand");
    await save.click();
    await expect(area.getByRole("alert")).toHaveText("You already have a type called “errand”.");
    await expect(box(3)).toHaveAttribute("aria-invalid", "true");
    await box(3).fill("   ");
    await save.click();
    await expect(area.getByRole("alert")).toHaveText("Enter a type");
    await box(3).fill("Fine");
    await expect(area.getByRole("alert")).toHaveCount(0);

    // Undo goes back to the list as last saved.
    await undo.click();
    await expect(area.getByRole("textbox")).toHaveCount(2);
    await expect(save).toBeDisabled();

    // They are on the dashboard's Tasks widget too, though no task has them.
    await page.goto("/");
    await page.getByRole("combobox", { name: "Filter by type" }).click({ timeout: 30_000 });
    await expect(page.getByRole("option", { name: "Errand", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    // Deleting waits for Save, and says so.
    await page.goto("/preferences/tasks");
    await area.getByRole("button", { name: "Delete type Errand" }).click();
    await expect(area.getByText("Saving will delete 1 type. Tasks that use it are kept.")).toBeVisible();
    await page.goto("/preferences/tasks"); // left without saving
    await expect(area.getByRole("textbox")).toHaveCount(2);
    await area.getByRole("button", { name: "Delete type Errand" }).click();
    await area.getByRole("button", { name: "Delete type Home-e2e" }).click();
    await expect(area.getByText("Saving will delete 2 types. Tasks that use them are kept.")).toBeVisible();
    await save.click();
    await expectSaved(save);
    await page.reload();
    await expect(area.getByText("You have no types yet.")).toBeVisible();
  });

  test("adds, renames and deletes tags the same way", async ({ page }) => {
    await signIn(page);
    await page.goto("/preferences/tasks");
    const area = page.getByRole("region", { name: "Tags", exact: true });
    const box = (n: number) => area.getByRole("textbox", { name: `Tag ${n}`, exact: true });
    const save = area.getByRole("button", { name: "Save tags" });

    // The box stops at the limit.
    await area.getByRole("button", { name: "Add tag" }).click();
    await box(1).fill("x".repeat(31));
    await expect(box(1)).toHaveValue("x".repeat(30));

    await box(1).fill("deep-focus");
    await save.click();
    await expect(page.getByText("Tags saved.")).toBeVisible();
    await expectSaved(save);
    await expect(area.getByRole("button", { name: "Add tag" })).toBeFocused();
    await box(1).fill("focus");
    await save.click();
    await expectSaved(save);
    await page.reload();
    await expect(box(1)).toHaveValue("focus");

    await area.getByRole("button", { name: "Delete tag focus" }).click();
    await save.click();
    await expectSaved(save);
    await page.reload();
    await expect(area.getByText("You have no tags yet.")).toBeVisible();
  });

  test.describe("calendar and Today options", () => {
    test.beforeEach(async () => {
      await resetCalendarPreferences(member.email);
    });
    test.afterAll(async () => {
      await resetCalendarPreferences(member.email);
    });

    const calendarHeader = (page: Page) => page.locator(".grid.grid-cols-7.border-b > div");

    test("changes the first day of the week on the dashboard calendar", async ({ page }) => {
      await signIn(page);
      await expect(calendarHeader(page)).toHaveText(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], {
        timeout: 30_000,
      });

      await page.goto("/preferences/calendar");
      await expect(page.getByRole("combobox", { name: "First day of the week" })).toContainText("Monday");
      await pick(page, "First day of the week", "Sunday");
      await expect(page.getByText("Preference saved.")).toBeVisible();

      // It's saved, not just shown: a fresh load still has it...
      await page.reload();
      await expect(page.getByRole("combobox", { name: "First day of the week" })).toContainText("Sunday");

      // ...and the dashboard's calendar now starts its weeks on Sunday.
      await page.goto("/");
      await expect(calendarHeader(page)).toHaveText(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], {
        timeout: 30_000,
      });
    });

    test("switches the Today view between a 12-hour and a 24-hour clock", async ({ page }) => {
      await signIn(page);
      await expect(page.getByText("1 PM", { exact: true })).toHaveCount(1, { timeout: 30_000 });
      await expect(page.getByText("13:00", { exact: true })).toHaveCount(0);

      await page.goto("/preferences");
      await page.getByRole("radio", { name: /24-hour/ }).click();
      await expect(page.getByText("Preference saved.")).toBeVisible();
      await page.reload();
      await expect(page.getByRole("radio", { name: /24-hour/ })).toBeChecked();

      await page.goto("/");
      await expect(page.getByText("13:00", { exact: true })).toHaveCount(1, { timeout: 30_000 });
      await expect(page.getByText("1 PM", { exact: true })).toHaveCount(0);
    });

    test("gives new events the default length, and Today snaps clicks to the chosen step", async ({ page }) => {
      await signIn(page);
      const grid = page.getByRole("button", { name: "Create an event at this time" });
      const startTime = page.getByLabel("Start time");
      const endTime = page.getByLabel("End time");
      // 10:14 on the grid: one pixel is one minute (an hour is 60px tall).
      const clickAt1014 = () => grid.click({ position: { x: 40, y: 10 * 60 + 14 } });

      // The defaults: a 60-minute event, snapping to 10 minutes.
      await expect(grid).toBeAttached({ timeout: 30_000 });
      await clickAt1014();
      await expect(startTime).toHaveValue("10:10");
      await expect(endTime).toHaveValue("11:10");
      await page.keyboard.press("Escape");

      await page.goto("/preferences/calendar");
      await pick(page, "Default event length", "30 minutes");
      await expect(page.getByText("Preference saved.")).toBeVisible();
      await page.goto("/preferences/today");
      await pick(page, "Snap interval", "30 minutes");
      await expect(page.getByText("Preference saved.").first()).toBeVisible();

      // 30-minute snap: 10:14 lands on 10:00; the event lasts 30 minutes.
      await page.goto("/");
      await expect(grid).toBeAttached({ timeout: 30_000 });
      await clickAt1014();
      await expect(startTime).toHaveValue("10:00");
      await expect(endTime).toHaveValue("10:30");
      await page.keyboard.press("Escape");

      // Finer: 5-minute snap puts it on 10:15.
      await page.goto("/preferences/today");
      await pick(page, "Snap interval", "5 minutes");
      await expect(page.getByText("Preference saved.").first()).toBeVisible();
      await page.goto("/");
      await expect(grid).toBeAttached({ timeout: 30_000 });
      await clickAt1014();
      await expect(startTime).toHaveValue("10:15");
      await expect(endTime).toHaveValue("10:45");
    });

    test("the Calendar's Add button also uses the default event length", async ({ page }) => {
      await signIn(page);
      await page.goto("/preferences/calendar");
      await pick(page, "Default event length", "2 hours");
      await expect(page.getByText("Preference saved.")).toBeVisible();

      await page.goto("/");
      const calendar = page
        .locator(".react-grid-item")
        .filter({ has: page.getByText("Calendar", { exact: true }) })
        .first();
      await calendar.getByRole("button", { name: "Add" }).click({ timeout: 30_000 });
      await expect(page.getByLabel("Start time")).toHaveValue("09:00");
      await expect(page.getByLabel("End time")).toHaveValue("11:00");
    });
  });
});
