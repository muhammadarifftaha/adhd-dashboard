import { expect, test, type Page } from "@playwright/test";

import { ensureAdmin, seedUser } from "./helpers";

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

// Other widgets have an "Add" button and "Reminder" fields too, so scope to what
// belongs to the tasks widget: its quick-add input and the open dialog.
const quickInput = (page: Page) => page.getByLabel("New task", { exact: true });
const quickForm = (page: Page) => page.locator("form").filter({ has: quickInput(page) });
const dialog = (page: Page) => page.getByRole("dialog");
const row = (page: Page, title: string) => page.getByRole("listitem").filter({ hasText: title });

// The pickers are shadcn Selects (a combobox button + a listbox rendered in a
// portal), so open one by its accessible name and click the option. Every picker's
// name is unique on the page, so no scoping is needed.
async function pick(page: Page, name: string, option: string) {
  await page.getByRole("combobox", { name, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

async function quickAdd(page: Page, title: string) {
  await quickInput(page).fill(title);
  await quickForm(page).getByRole("button", { name: "Add" }).click();
  await expect(row(page, title)).toBeVisible();
}

test.describe("tasks widget", () => {
  test.beforeAll(async ({ baseURL }) => {
    await ensureAdmin(baseURL!);
    member = await seedUser(baseURL!, {
      email: "tasks@example.com",
      username: "taskme",
      name: "Task Me",
    });
  });

  test("adds tasks with a deadline, reminder, ranking, type and tags, then ticks one off", async ({ page }) => {
    await signIn(page);
    await expect(quickInput(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("No tasks yet")).toBeVisible();

    await quickAdd(page, "Quick one");
    await expect(quickInput(page)).toHaveValue("");

    await quickForm(page).getByRole("button", { name: "Details…" }).click();
    const form = dialog(page);
    await form.getByLabel("Task title").fill("Pay rent");
    await pick(page, "Priority", "High");
    await pick(page, "Urgency", "Urgent");
    await form.getByLabel("Type", { exact: true }).fill("Home");
    await form.getByLabel("Tags").fill("bills");
    await form.getByLabel("Tags").press("Enter");
    await form.getByLabel("Deadline date").fill("2099-01-01");
    await pick(page, "Reminder", "Custom date & time…");
    await form.getByLabel("Reminder date").fill("2099-01-02");
    await form.getByLabel("Reminder time").fill("09:00");
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form).toHaveCount(0);

    const rent = row(page, "Pay rent");
    await expect(rent.getByText("High")).toBeVisible();
    await expect(rent.getByText("Urgent")).toBeVisible();
    await expect(rent.getByText("Home")).toBeVisible();
    await expect(rent.getByText("#bills")).toBeVisible();
    await expect(rent.getByText("1 Jan")).toBeVisible();
    await expect(rent.getByText("2 Jan, 9:00 AM")).toBeVisible();

    // Smart rank: the urgent, high-priority task outranks the plain one.
    const order = page.getByRole("checkbox", { name: /^Complete task:/ });
    await expect(order.first()).toHaveAttribute("aria-label", "Complete task: Pay rent");

    // Its reminder belongs to the task, so the Reminders widget doesn't list it.
    await expect(page.getByText("No reminders yet")).toBeVisible();

    // Tick it off: it leaves the open list and appears under "done".
    await page.getByRole("checkbox", { name: "Complete task: Pay rent" }).click();
    await expect(row(page, "Pay rent")).toHaveCount(0);
    await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "done" }).click();
    await expect(row(page, "Pay rent")).toBeVisible();
    await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "open" }).click();

    // Edit and delete.
    await page.getByRole("button", { name: "Edit task: Quick one" }).click();
    await dialog(page).getByLabel("Task title").fill("Quick two");
    await dialog(page).getByRole("button", { name: "Save" }).click();
    await expect(row(page, "Quick two")).toBeVisible();

    await page.getByRole("button", { name: "Delete task: Quick two" }).click();
    await expect(row(page, "Quick two")).toHaveCount(0);
  });

  test("renames the priority levels and shows the new name", async ({ page }) => {
    await signIn(page);
    await expect(quickInput(page)).toBeVisible({ timeout: 30_000 });
    await quickAdd(page, "Rename check");

    await page.getByRole("button", { name: "Edit task: Rename check" }).click();
    await pick(page, "Priority", "High");
    await dialog(page).getByRole("button", { name: "Save" }).click();
    await expect(row(page, "Rename check").getByText("High")).toBeVisible();

    await page.getByRole("button", { name: "Customise tasks" }).click();
    await dialog(page).getByLabel("priority level 3 name").fill("Critical");
    await dialog(page).getByRole("button", { name: "Save names" }).click();
    await expect(page.getByText("Names saved.")).toBeVisible();
    await page.keyboard.press("Escape");

    await expect(row(page, "Rename check").getByText("Critical")).toBeVisible();
    await expect(row(page, "Rename check").getByText("High")).toHaveCount(0);

    // Duplicate names are refused and nothing changes.
    await page.getByRole("button", { name: "Customise tasks" }).click();
    await dialog(page).getByLabel("priority level 1 name").fill("critical");
    await dialog(page).getByRole("button", { name: "Save names" }).click();
    await expect(dialog(page).getByRole("alert")).toHaveText("Each level needs a different name");

    // Put the defaults back so other specs see the usual names.
    await dialog(page).getByRole("button", { name: "Reset to defaults" }).click();
    await dialog(page).getByRole("button", { name: "Save names" }).click();
    await expect(page.getByText("Names saved.").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(row(page, "Rename check").getByText("High")).toBeVisible();
  });

  test("filters by type and tag, re-sorts, flags overdue, and clears a reminder", async ({ page }) => {
    await signIn(page);
    await expect(quickInput(page)).toBeVisible({ timeout: 30_000 });

    const create = async (title: string, fill: (form: ReturnType<typeof dialog>) => Promise<void>) => {
      await quickForm(page).getByRole("button", { name: "Details…" }).click();
      await dialog(page).getByLabel("Task title").fill(title);
      await fill(dialog(page));
      await dialog(page).getByRole("button", { name: "Save" }).click();
      await expect(row(page, title)).toBeVisible();
    };

    await create("Filter work", async (f) => {
      await f.getByLabel("Type", { exact: true }).fill("Work-e2e");
      await f.getByLabel("Tags").fill("alpha");
      await f.getByLabel("Tags").press("Enter");
      await pick(page, "Priority", "Low");
      await pick(page, "Urgency", "Not urgent");
      await f.getByLabel("Deadline date").fill("2020-01-01"); // long past
      await pick(page, "Reminder", "Custom date & time…");
      await f.getByLabel("Reminder date").fill("2099-03-03");
    });
    await create("Filter home", async (f) => {
      await f.getByLabel("Type", { exact: true }).fill("Home-e2e");
      await f.getByLabel("Tags").fill("beta");
      await f.getByLabel("Tags").press("Enter");
      await pick(page, "Priority", "High");
    });

    // An overdue open task says so.
    await expect(row(page, "Filter work").getByText("overdue")).toBeVisible();
    await expect(row(page, "Filter home").getByText("overdue")).toHaveCount(0);

    // Filter by type, then by tag.
    await pick(page, "Filter by type", "Work-e2e");
    await expect(row(page, "Filter work")).toBeVisible();
    await expect(row(page, "Filter home")).toHaveCount(0);
    await pick(page, "Filter by type", "All types");
    await pick(page, "Filter by tag", "#beta");
    await expect(row(page, "Filter home")).toBeVisible();
    await expect(row(page, "Filter work")).toHaveCount(0);
    await pick(page, "Filter by tag", "All tags");

    // Sorting by priority puts the High one first; by deadline, the dated one first.
    const names = () => page.getByRole("checkbox", { name: /^Complete task: Filter/ });
    await pick(page, "Sort tasks", "Priority");
    await expect(names().first()).toHaveAttribute("aria-label", "Complete task: Filter home");
    await pick(page, "Sort tasks", "Deadline");
    await expect(names().first()).toHaveAttribute("aria-label", "Complete task: Filter work");

    // Clearing the reminder in the editor removes its badge.
    await expect(row(page, "Filter work").getByText("3 Mar")).toBeVisible();
    await page.getByRole("button", { name: "Edit task: Filter work" }).click();
    await pick(page, "Reminder", "No reminder");
    await dialog(page).getByRole("button", { name: "Save" }).click();
    await expect(row(page, "Filter work").getByText("3 Mar")).toHaveCount(0);
  });

  test("picks a reminder from presets relative to the deadline, or a custom time", async ({ page }) => {
    await signIn(page);
    await expect(quickInput(page)).toBeVisible({ timeout: 30_000 });
    await quickAdd(page, "Preset reminder");

    await page.getByRole("button", { name: "Edit task: Preset reminder" }).click();
    const form = dialog(page);
    const reminder = form.getByRole("combobox", { name: "Reminder", exact: true });

    // With no deadline there is nothing to be "before", so only none/custom are offered.
    await expect(reminder).toContainText("No reminder");
    await reminder.click();
    await expect(page.getByRole("option", { name: "10 minutes before" })).toHaveCount(0);
    await expect(page.getByRole("option", { name: "Custom date & time…" })).toBeVisible();
    await page.keyboard.press("Escape");
    // The custom inputs stay out of the way until asked for.
    await expect(form.getByLabel("Reminder date")).toHaveCount(0);

    // With a deadline, the presets appear and show the time they resolve to.
    await form.getByLabel("Deadline date").fill("2099-05-05");
    await form.getByLabel("Deadline time").fill("10:00");
    await pick(page, "Reminder", "10 minutes before");
    await expect(form.getByText(/Reminds you .*9:50 AM/)).toBeVisible();
    await expect(form.getByLabel("Reminder date")).toHaveCount(0);
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form).toHaveCount(0);
    await expect(row(page, "Preset reminder").getByText("5 May, 9:50 AM")).toBeVisible();

    // Reopening shows the same preset (it is recognised from the saved times).
    await page.getByRole("button", { name: "Edit task: Preset reminder" }).click();
    await expect(dialog(page).getByRole("combobox", { name: "Reminder", exact: true })).toContainText(
      "10 minutes before",
    );

    // Custom reveals the date and time inputs.
    await pick(page, "Reminder", "Custom date & time…");
    await dialog(page).getByLabel("Reminder date").fill("2099-05-04");
    await dialog(page).getByLabel("Reminder time").fill("18:30");
    await dialog(page).getByRole("button", { name: "Save" }).click();
    await expect(row(page, "Preset reminder").getByText("4 May, 6:30 PM")).toBeVisible();

    // Removing the deadline drops a preset back to "No reminder" (custom is kept).
    await page.getByRole("button", { name: "Edit task: Preset reminder" }).click();
    await expect(dialog(page).getByRole("combobox", { name: "Reminder", exact: true })).toContainText(
      "Custom date & time",
    );
    await pick(page, "Reminder", "1 day before");
    await dialog(page).getByRole("button", { name: "Clear deadline" }).click();
    await expect(dialog(page).getByRole("combobox", { name: "Reminder", exact: true })).toContainText(
      "No reminder",
    );
    await dialog(page).getByRole("button", { name: "Save" }).click();
    await expect(row(page, "Preset reminder").getByText("4 May, 6:30 PM")).toHaveCount(0);
  });

  test("refuses a preset whose time has already passed", async ({ page }) => {
    await signIn(page);
    await expect(quickInput(page)).toBeVisible({ timeout: 30_000 });
    await quickAdd(page, "Too late preset");

    await page.getByRole("button", { name: "Edit task: Too late preset" }).click();
    await dialog(page).getByLabel("Deadline date").fill("2020-01-01");
    await pick(page, "Reminder", "At the deadline");
    await dialog(page).getByRole("button", { name: "Save" }).click();

    await expect(dialog(page).getByRole("alert")).toContainText("already passed");
    await expect(dialog(page)).toBeVisible(); // nothing was saved, and the form stays open
  });

  test("nests subtasks one level deep and completes them with their parent", async ({ page }) => {
    await signIn(page);
    await expect(quickInput(page)).toBeVisible({ timeout: 30_000 });
    await quickAdd(page, "Plan trip");

    await page.getByRole("button", { name: "Add subtask to: Plan trip" }).click();
    await expect(dialog(page).getByRole("heading", { name: "New subtask" })).toBeVisible();
    await dialog(page).getByLabel("Task title").fill("Book flights");
    await dialog(page).getByRole("button", { name: "Save" }).click();

    await expect(row(page, "Book flights")).toBeVisible();
    await expect(row(page, "Plan trip").first().getByText("0/1")).toBeVisible();
    // Only one level: a subtask offers no "add subtask" button.
    await expect(page.getByRole("button", { name: "Add subtask to: Book flights" })).toHaveCount(0);

    await page.getByRole("checkbox", { name: "Complete task: Plan trip" }).click();
    await expect(row(page, "Plan trip")).toHaveCount(0);
    await expect(row(page, "Book flights")).toHaveCount(0); // completed with its parent

    await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "done" }).click();
    await expect(row(page, "Book flights")).toBeVisible();
    await expect(row(page, "Plan trip").first().getByText("1/1")).toBeVisible();
  });

  test("links tasks: a blocked task shows as blocked until its blocker is done", async ({ page }) => {
    await signIn(page);
    await expect(quickInput(page)).toBeVisible({ timeout: 30_000 });
    await quickAdd(page, "Write draft");
    await quickAdd(page, "Publish post");

    await page.getByRole("button", { name: "Edit task: Publish post" }).click();
    const links = dialog(page).getByRole("region", { name: "Linked tasks" });
    await pick(page, "Link type", "is blocked by");
    await pick(page, "Task to link", "Write draft");
    await links.getByRole("button", { name: "Link" }).click();
    await expect(links.getByRole("listitem").filter({ hasText: "Blocked by" })).toContainText("Write draft");
    await page.keyboard.press("Escape");

    await expect(row(page, "Publish post").getByText("Blocked")).toBeVisible();
    await expect(row(page, "Write draft").getByText("Blocked")).toHaveCount(0);

    await page.getByRole("checkbox", { name: "Complete task: Write draft" }).click();
    await expect(row(page, "Publish post").getByText("Blocked")).toHaveCount(0);

    // The link itself survives, still listed on the blocked task.
    await page.getByRole("button", { name: "Edit task: Publish post" }).click();
    await expect(dialog(page).getByRole("region", { name: "Linked tasks" }).getByText("Write draft")).toBeVisible();
  });
});
