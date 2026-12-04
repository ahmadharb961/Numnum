// Runs once when the server starts (Next.js). The keep-warm timer lives in instrumentation-node.ts,
// loaded only on the Node.js server (Next also compiles this file for its edge runtime).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./instrumentation-node");
  }
}
