// Next.js calls `register` once when a server instance starts. The reminder
// scanner needs the Node.js runtime (Prisma, Resend), so it is imported only
// there, from a separate file, to keep it out of the Edge bundle.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./instrumentation-node");
  }
}
