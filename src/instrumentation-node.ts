import { logger } from "@/lib/logger";
import { scanDueReminders } from "@/lib/reminders/scan";

// How often to look for due reminders. Reminders fire within this window of
// their time. Set REMINDER_SCAN_INTERVAL_MS=0 to disable the scanner entirely
// (e.g. on a replica that shouldn't deliver reminders).
const DEFAULT_INTERVAL_MS = 30_000;
const intervalMs = Number(process.env.REMINDER_SCAN_INTERVAL_MS ?? DEFAULT_INTERVAL_MS);

// One timer per process, even if this module is evaluated again (dev reloads).
const globalForScanner = globalThis as unknown as {
  reminderScanTimer?: ReturnType<typeof setInterval>;
};

if (Number.isFinite(intervalMs) && intervalMs > 0 && !globalForScanner.reminderScanTimer) {
  const log = logger.child({ module: "reminders" });
  let running = false; // skip a tick if the previous scan is still in flight

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await scanDueReminders();
    } catch (error) {
      // A scan failure (e.g. DB briefly down) must never crash the server.
      log.error({ error }, "Reminder scan failed");
    } finally {
      running = false;
    }
  };

  globalForScanner.reminderScanTimer = setInterval(tick, intervalMs);
  // Don't let the timer alone keep the process alive on shutdown.
  globalForScanner.reminderScanTimer.unref();
  log.info({ intervalMs }, "Reminder scanner started");
}
