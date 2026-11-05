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
    await form.getByLabel("Priority", { exact: true }).selectOption({ label: "High" });
    await form.getByLabel("Urgency", { exact: true }).selectOption({ label: "Urgent" });
    await form.getByLabel("Type", { exact: true }).fill("Home");
    await form.getByLabel("Tags").fill("bills");
    await form.getByLabel("Tags").press("Enter");
    await form.getByLabel("Deadline date").fill("2099-01-01");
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
    await dialog(page).getByLabel("Priority", { exact: true }).selectOption({ label: "High" });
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
    await links.getByLabel("Link type").selectOption({ label: "is blocked by" });
    await links.getByLabel("Task to link").selectOption({ label: "Write draft" });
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
