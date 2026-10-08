import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const DEFAULT_BATCH_SIZE = 3;
const TEST_FILE_PATTERN = /\.test\.(ts|tsx)$/;

// Node >= 18.20/20.12 refuses to spawn `.cmd` shims without a shell (CVE-2024-27980
// hardening), so `npx.cmd` fails with EINVAL on Windows. Run vitest's own entry
// script through the current Node executable instead: the same result on every
// platform, no shell interpolation, and no npx resolution overhead.
export function resolveVitestEntry({ root = process.cwd() } = {}) {
  return path.join(root, "node_modules", "vitest", "vitest.mjs");
}

function vitestCommandArgs(root, extraArgs) {
  return [resolveVitestEntry({ root }), "run", ...extraArgs];
}

function normalizePathForVitest(filePath) {
  return filePath.split(path.sep).join("/");
}

export function discoverVitestTestFiles({ root = process.cwd(), sourceDir = "src" } = {}) {
  const sourceRoot = path.resolve(root, sourceDir);
  const discovered = [];

  function walk(directory) {
    if (!fs.existsSync(directory)) {
      return;
    }

    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(entryPath);
        continue;
      }

      if (entry.isFile() && TEST_FILE_PATTERN.test(entry.name)) {
        discovered.push(normalizePathForVitest(path.relative(root, entryPath)));
      }
    }
  }

  walk(sourceRoot);
  return discovered.sort();
}

export function chunkTestFiles(files, batchSize = DEFAULT_BATCH_SIZE) {
  const normalizedBatchSize = Number.isInteger(batchSize) && batchSize > 0 ? batchSize : DEFAULT_BATCH_SIZE;
  const chunks = [];

  for (let index = 0; index < files.length; index += normalizedBatchSize) {
    chunks.push(files.slice(index, index + normalizedBatchSize));
  }

  return chunks;
}

export function shouldRunVitestInBatches({ passthroughArgs, env = process.env } = {}) {
  return passthroughArgs.length === 0 && env.SIMSUITE_VITEST_BATCHED !== "0";
}

export function buildVitestInvocation({
  argv = process.argv,
  env = process.env,
  root = process.cwd(),
} = {}) {
  const passthroughArgs = argv.slice(2);

  return {
    command: process.execPath,
    args: vitestCommandArgs(root, passthroughArgs),
    env: {
      ...env,
      NODE_ENV: "test",
    },
    passthroughArgs,
  };
}

function runVitest(invocation, args) {
  const result = spawnSync(invocation.command, args, {
    env: invocation.env,
    stdio: "inherit",
    shell: false,
  });

  if (result.error) {
    throw new Error(`Could not start ${invocation.command}: ${result.error.message}`);
  }

  return result.status ?? 1;
}

export function run(argv = process.argv) {
  const invocation = buildVitestInvocation({ argv });

  if (!shouldRunVitestInBatches({ passthroughArgs: invocation.passthroughArgs, env: invocation.env })) {
    return runVitest(invocation, invocation.args);
  }

  const testFiles = discoverVitestTestFiles();
  if (testFiles.length === 0) {
    return runVitest(invocation, invocation.args);
  }

  const configuredBatchSize = Number.parseInt(invocation.env.SIMSUITE_VITEST_BATCH_SIZE ?? "", 10);
  const batches = chunkTestFiles(testFiles, configuredBatchSize);

  for (const [index, batch] of batches.entries()) {
    console.log(`\n[run-vitest] batch ${index + 1}/${batches.length}: ${batch.join(" ")}`);
    const batchPool = invocation.env.SIMSUITE_VITEST_BATCH_POOL ?? "forks";
    const status = runVitest(
      invocation,
      vitestCommandArgs(process.cwd(), ["--pool", batchPool, ...batch]),
    );
    if (status !== 0) {
      return status;
    }
  }

  return 0;
}

function main() {
  try {
    process.exitCode = run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

const modulePath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === modulePath) {
  main();
}
