import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  PROBE_PAYLOAD,
  assertSafeAnchor,
  buildProbeLauncher,
  buildRemotePushLauncher,
  canonicalJson,
  decodeFramedJson,
  detectTargetPlatform,
  encodeFramedJson,
  encodePushFrames,
  sha256,
} from "../shared/frame-codec.ts";

test("Chinese and >4KB payload round trip with terminal noise", () => {
  const lines = encodeFramedJson("r", PROBE_PAYLOAD);
  assert.ok(canonicalJson(PROBE_PAYLOAD).length > 4096);
  assert.deepEqual(
    decodeFramedJson(["shell$ echo something", ...lines.flatMap((l) => [l, "prompt>"])], "r"),
    PROBE_PAYLOAD,
  );
  const bytes = new TextEncoder().encode(canonicalJson(PROBE_PAYLOAD));
  assert.equal(sha256(bytes), createHash("sha256").update(bytes).digest("hex"));
});

function runPython(...args: string[]) {
  const options = {
    encoding: "utf8" as const,
    env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
  };
  const flags = ["-X", "utf8", "-B"];
  for (const executable of [process.env.PYTHON, "python", "python3"]) {
    if (!executable) continue;
    const probe = spawnSync(executable, [...flags, "-c", "pass"], options);
    if ((probe.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") continue;
    if (probe.error) throw probe.error;
    if (probe.status !== 0) continue;
    const result = spawnSync(executable, [...flags, ...args], options);
    if (result.error) throw result.error;
    return result;
  }
  throw new Error("Python executable unavailable");
}

test("Python sort_keys UTF-8 bytes match including Unicode key order", () => {
  const value = { 中: "你好", z: [1, true, null], a: { z: 2, a: 1 }, "\uE000": 4, "😀": 3 };
  const py = runPython(
    "-c",
    "import sys,json;print(json.dumps(json.loads(sys.argv[1]),ensure_ascii=False,sort_keys=True,separators=(',',':')))",
    JSON.stringify(value),
  );
  assert.equal(py.status, 0, py.stderr);
  assert.equal(canonicalJson(value), py.stdout.trim());
});

test("SHA256 tampering, missing chunks, order, ID, Base64 and END rejected", () => {
  const good = encodeFramedJson("r", PROBE_PAYLOAD);
  const tamper = [...good];
  tamper[0] = tamper[0].replace(/:[a-f0-9]{64}@@$/, ":" + "0".repeat(64) + "@@");
  assert.throws(() => decodeFramedJson(tamper, "r"), /SHA256/);
  assert.throws(() => decodeFramedJson(good.filter((_, i) => i !== 2), "r"), /chunk/);
  assert.throws(() => decodeFramedJson(good.slice(0, -1), "r"), /END/);
  assert.throws(() => decodeFramedJson(good, "other"), /BEGIN/);
  const bad = [...good];
  bad[1] = bad[1].replace(":0:", ":2:");
  assert.throws(() => decodeFramedJson(bad, "r"), /chunk/);
  const b64 = encodeFramedJson("r", {});
  b64[1] = "@@PASEO_SHARED_CHUNK:0:!!!!@@";
  assert.throws(() => decodeFramedJson(b64, "r"));
  assert.throws(() => encodeFramedJson("r;rm", {}));
});

test("platform detection is explicit and root anchors never launched", () => {
  assert.equal(detectTargetPlatform("C:\\Users\\me"), "win32");
  assert.equal(detectTargetPlatform("/home/me"), "posix");
  for (const p of ["~", "relative", ""]) assert.throws(() => detectTargetPlatform(p));
  for (const p of ["/", "//", "/tmp/..", "C:/Users/..", "C:/", "C:\\", "C:\\\\"]) {
    assert.throws(() => buildProbeLauncher(p, "r"), /anchor/);
    assert.throws(() => buildRemotePushLauncher(p, { requestId: "r", expectedServerId: "srv" }), /anchor/);
  }
});

test("launchers select verified Python and WindowsApps is filtered", () => {
  const posix = buildProbeLauncher("/home/me", "r");
  assert.equal(posix.command, "/bin/sh");
  for (const word of ["python3.12", "python3.11", "python3.10", "anaconda3", "miniconda3", ".pyenv", "sys.version_info"]) {
    assert.ok(posix.args[1].includes(word));
  }
  const win = buildProbeLauncher("C:\\Users\\me", "r");
  assert.deepEqual(win.args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
  const decoded = Buffer.from(win.args[3], "base64").toString("utf16le");
  assert.match(decoded, /WindowsApps/);
  assert.match(decoded, /-notmatch/);
  assert.match(decoded, /sys\.version_info/);
});

test("real POSIX launcher emits exact Python frames and exits immediately on ACK or stdin EOF", { skip: process.platform === "win32" }, () => {
  const l = buildProbeLauncher("/tmp", "integration");
  const r = spawnSync(l.command, l.args, { input: "ACK\n", encoding: "utf8", timeout: 5000 });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split(/\r?\n/);
  assert.deepEqual(decodeFramedJson(lines, "integration"), PROBE_PAYLOAD);
  assert.deepEqual(lines.filter((x) => x.startsWith("@@")), encodeFramedJson("integration", PROBE_PAYLOAD));

  const start = Date.now();
  const eofRes = spawnSync(l.command, l.args, { input: "", encoding: "utf8", timeout: 5000 });
  const elapsed = Date.now() - start;
  assert.equal(eofRes.status, 0, eofRes.stderr);
  assert.ok(elapsed < 4000, `emit() hung on stdin EOF (${elapsed}ms)`);
});

test("anchor validation rejects relative, parent traversal and normalized roots", () => {
  for (const path of [
    "~/../../..",
    "~\\..",
    "relative/path",
    "/tmp/..",
    "/tmp/../safe",
    "C:\\Users\\..\\safe",
    "~//sub",
    "~/./sub",
    "~/sub/",
    "~/a:b",
    "/./",
    "C:/./",
  ]) {
    assert.throws(() => assertSafeAnchor(path), /anchor/);
  }
  for (const path of ["~", "~/sub", "~/sub\\child", "/tmp/safe", "/tmp/./safe/", "C:\\Users\\test", "C:/Users/test"]) {
    assert.doesNotThrow(() => assertSafeAnchor(path));
  }
});

test("dotted Python-compatible request IDs round trip; 129 characters rejected", () => {
  const id = "req.1_a-b";
  const payload = { text: "中文" };
  assert.deepEqual(decodeFramedJson(encodeFramedJson(id, payload), id), payload);
  assert.doesNotThrow(() => buildProbeLauncher("/tmp", id));
  assert.deepEqual(decodeFramedJson(encodeFramedJson("x".repeat(128), payload), "x".repeat(128)), payload);
  for (const badId of ["x".repeat(129), "bad/id", "bad:id", ""]) {
    assert.throws(() => encodeFramedJson(badId, payload), /requestId/);
    assert.throws(() => decodeFramedJson([], badId), /requestId/);
    assert.throws(() => buildProbeLauncher("/tmp", badId), /requestId/);
    assert.throws(() => encodePushFrames(badId, new Uint8Array([1, 2, 3])), /requestId/);
  }
});

test("production Windows push launcher doubles quotes, excludes store aliases, encodes ASCII Python, and stays well below 28000 char budget", () => {
  const l = buildRemotePushLauncher("C:\\Users\\developer\\workspace", {
    requestId: "push-win-compact",
    expectedServerId: "srv_test_win_001",
    paseoHome: "C:\\Users\\developer\\.paseo",
  });
  assert.equal(l.platform, "win32");
  const ps = Buffer.from(l.args[3], "base64").toString("utf16le");
  assert.match(ps, /b64decode\(''/);
  const codeMatch = /^\$code='([\s\S]*?)'; \$candidates=/.exec(ps);
  assert.ok(codeMatch, "Expected embedded $code wrapper in Windows push launcher");
  const pyWrapper = codeMatch[1].replace(/''/g, "'").replace(/\nexec\(out\)\s*$/, "\nimport sys;sys.stdout.buffer.write(out)\n");
  const decompressed = runPython("-c", pyWrapper);
  assert.equal(decompressed.status, 0, decompressed.stderr);
  assert.match(decompressed.stdout, /threading\.Timer\(240,/);
  assert.match(ps, /WindowsApps/);
  assert.match(ps, /-notmatch/);
  assert.equal(/[^\x00-\x7f]/.test(ps), false);
  const totalLen = [l.command, ...l.args].map((x) => '"' + x.replace(/"/g, '\\"') + '"').join(" ").length;
  assert.ok(totalLen < 20000, `Expected compact Windows push launcher < 20000 chars, got ${totalLen}`);

  // Reject oversized input before terminal creation
  assert.throws(
    () =>
      buildRemotePushLauncher("C:/Users/test", {
        requestId: "r",
        expectedServerId: "s",
        paseoHome: "C:/" + Array.from({ length: 4000 }, () => createHash("sha256").update(String(Math.random())).digest("hex")).join(""),
      }),
    /command.*(length|long|limit)/i,
  );
});
