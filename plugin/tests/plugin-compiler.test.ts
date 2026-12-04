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

test("real Paseo compiler builds both entries without plugin-local dependencies", async (t) => {
  if (!existsSync(compiler)) {
    t.skip("Paseo runtime compiler not installed in this environment");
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
    const { compileDirectoryPlugin } = await import(pathToFileURL(resolve(compiler)).href);
    const result = await compileDirectoryPlugin(plugin, "0.16.1");
    assert.equal(result.manifest.id, "paseo-fleet");
    assert.ok(result.clientBundle?.length);
    assert.ok(result.serverBundle?.length);
    assert.match(result.clientBundle, /addSidebarFooterItem/);
    assert.doesNotMatch(result.clientBundle, /addSidebarHeaderItem/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
