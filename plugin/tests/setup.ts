import { existsSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const pluginDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const localRequire = createRequire(join(pluginDir, "package.json"));
const runtimeApp =
  process.env.PASEO_RUNTIME_APP ?? join(homedir(), ".local/share/paseo-runtime/app");
const runtimePkg = join(runtimeApp, "package.json");
const runtimeRequire = existsSync(runtimePkg) ? createRequire(runtimePkg) : null;

const PASEO_PLUGIN_SHIM_SOURCE = `
const RPC_NAME = /^[a-z][a-z0-9._-]*$/;
export function defineRpc(definition) {
  const name = definition.name.trim();
  if (!RPC_NAME.test(name)) {
    throw new Error(\`Invalid plugin RPC method: \${definition.name}\`);
  }
  return { ...definition, name };
}
export function defineSettings(definition) {
  if (!/^[a-z][a-z0-9_-]*$/.test(definition.id)) {
    throw new Error("Invalid settings ID");
  }
  if (definition.scope !== "host") {
    throw new Error("Only host-scoped settings are supported");
  }
  if (!Number.isSafeInteger(definition.version) || definition.version < 1) {
    throw new Error("Invalid settings version");
  }
  return definition;
}
`;
const PASEO_PLUGIN_SHIM_URL = `data:text/javascript;base64,${Buffer.from(PASEO_PLUGIN_SHIM_SOURCE).toString("base64")}`;

function tryResolve(req: NodeRequire | null, specifier: string): string | null {
  if (!req) return null;
  try {
    return pathToFileURL(req.resolve(specifier)).href;
  } catch {
    return null;
  }
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "zod") {
      const resolved = tryResolve(runtimeRequire, "zod") ?? tryResolve(localRequire, "zod");
      if (resolved) return { url: resolved, shortCircuit: true };
    }
    if (specifier === "@getpaseo/plugin") {
      const resolved =
        tryResolve(runtimeRequire, "@getpaseo/plugin") ??
        tryResolve(localRequire, "@getpaseo/plugin") ??
        PASEO_PLUGIN_SHIM_URL;
      return { url: resolved, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
