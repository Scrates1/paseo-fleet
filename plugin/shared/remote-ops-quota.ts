import type { RemoteApi, Rpc } from "./remote-api.ts";
import { currentPools, hubQuotaRpc } from "./contracts-quota.ts";
import { buildQuotaLauncher } from "./frame-codec.ts";
import { inspectMountedSkills } from "./remote-ops.ts";
import { withLeasedAnchorTerminal } from "./remote-ops-anchor.ts";
import { pollFramedResult } from "./remote-ops-snapshot-push.ts";

export async function readDeviceQuota(
  api: RemoteApi,
  rpc: Rpc,
  input: { targetServerId: string; refresh: boolean },
  assertActive: () => void,
) {
  const { targetServerId, refresh } = hubQuotaRpc.input.parse(input);
  const { config } = await api.config.get();
  const mount = inspectMountedSkills(config.appendSystemPrompt ?? "", ["paseo-engineering"]);
  const { paseoHome: home, installedDigest: digest } = mount;
  if (!mount.skillMounted || !home || !digest) throw Error("Missing managed skill");
  assertActive();
  const result = await withLeasedAnchorTerminal(api, rpc, {
    targetServerId,
    clientInstanceId: "fleet_quota",
    operation: "quota",
    ttlSeconds: 90,
    renewEveryMs: 25000,
    buildLauncher(directory, requestId) {
      assertActive();
      return buildQuotaLauncher(directory, { requestId, serverId: targetServerId, home, digest, refresh });
    },
  }, async ctx => {
    const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
    const raw = await pollFramedResult({ ...ctx, wait }, 375);
    const parsed = hubQuotaRpc.output.parse(raw);
    if (parsed.serverId !== targetServerId) throw Error("Quota device mismatch");
    return parsed.projection;
  });
  assertActive();
  return { ...result, pools: currentPools(result.pools) };
}
