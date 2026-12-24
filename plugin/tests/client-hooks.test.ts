import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import "./setup.ts";

// Exercise our hook adapter against the SDK's contract-bound shape without a renderer.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react")
      return {
        url: "data:text/javascript," + encodeURIComponent("export const useMemo=(factory)=>factory();"),
        shortCircuit: true,
      };
    if (specifier === "@getpaseo/plugin/client")
      return {
        url:
          "data:text/javascript," +
          encodeURIComponent(
            'export function useRpc(contract){if(!contract?.name)throw Error("contract required");return async input=>({method:contract.name,input});}',
          ),
        shortCircuit: true,
      };
    return next(specifier, context);
  },
});

const { useManagerRpc } = await import("../client/use-manager-rpc.ts");
const c = await import("../shared/contracts.ts");
const pushContracts = await import("../shared/contracts-push.ts");
const { hubQuotaRpc } = await import("../shared/contracts-quota.ts");

test("UI dispatcher binds all thirteen client-facing pure-Hub SDK RPC contracts and rejects server-internal ones", async () => {
  const rpc = useManagerRpc();
  for (const contract of [
    c.observationListRpc,
    c.hubHostsListRpc,
    c.hubHostsAddRpc,
    c.hubHostsRemoveRpc,
    c.hubInspectRpc,
    hubQuotaRpc,
    c.hubPushRpc,
    pushContracts.hubPushStartRpc,
    pushContracts.hubPushStatusRpc,
    c.hubKitGetRpc,
    c.hubKitPublishRpc,
    c.hubKitInitRpc,
    c.hubPluginVersionRpc,
  ]) {
    assert.deepEqual(await rpc(contract, { serverId: "s" }), {
      method: contract.name,
      input: { serverId: "s" },
    });
  }
  assert.throws(() => rpc(c.leaseClaimRpc, { targetServerId: "s" }), /Unsupported client RPC/);
});
