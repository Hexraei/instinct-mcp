// Runs every test file, each in its own process. Run: npm test
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

for (const name of ["run", "sending", "connection", "guardrails", "package"]) {
  console.log(`\n# ${name}`);
  const r = spawnSync(process.execPath, [fileURLToPath(new URL(`${name}.mjs`, import.meta.url))], { stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`\nFAILED: test/${name}.mjs`);
    process.exit(1);
  }
}
console.log("\nAll tests passed");
