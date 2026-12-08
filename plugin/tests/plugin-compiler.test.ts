import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const runtimeApp =
  process.env.PASEO_RUNTIME_APP ?? join(homedir(), ".local/share/paseo-runtime/app");
const compiler = join(
  runtimeApp,
  "node_modules/@getpaseo/server/dist/server/server/plugins/compiler.js",
);

async function assertCompiles(plugin: string) {
  const { compileDirectoryPlugin } = await import(pathToFileURL(resolve(compiler)).href);
  const result = await compileDirectoryPlugin(plugin, "0.16.1");
  assert.equal(result.manifest.id, "paseo-fleet");
  assert.ok(result.clientBundle?.length);
  assert.ok(result.serverBundle?.length);
  assert.match(result.clientBundle, /addSidebarFooterItem/);
  assert.doesNotMatch(result.clientBundle, /addSidebarHeaderItem/);
}

test("real Paseo compiler builds both entries without plugin-local dependencies", async (t) => {
  const archivedPlugin = process.env.PASEO_PLUGIN_DIR;
  if (archivedPlugin !== undefined) {
    for (const entry of ["node_modules", "package-lock.json", "tests"]) {
      assert.equal(existsSync(join(archivedPlugin, entry)), false, `Unexpected archive entry: ${entry}`);
    }
  }
  if (!existsSync(compiler)) {
    if (process.env.PASEO_REQUIRE_COMPILER === "1") {
      assert.fail(`Required Paseo compiler missing at ${compiler}`);
    }
    t.skip("Paseo runtime compiler not installed in this environment");
    return;
  }
  if (archivedPlugin !== undefined) {
    await assertCompiles(archivedPlugin);
    return;
  }
  const directory = await mkdtemp(join(tmpdir(), "paseo-fleet-compiler-"));
  try {
    const source = fileURLToPath(new URL("../", import.meta.url));
    const plugin = join(directory, "plugin");
    await cp(source, plugin, {
      recursive: true,
      filter: (p) => !["node_modules", ".git"].includes(basename(p)),
    });
    assert.equal(existsSync(join(plugin, "node_modules")), false);
    await assertCompiles(plugin);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
