import { useMemo } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import * as c from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";

/** The SDK hook binds one contract per call; expose an injectable dispatcher for client-facing Hub RPCs. */
export function useManagerRpc(): Rpc {
  const list = useRpc(c.observationListRpc);
  const hubHostsList = useRpc(c.hubHostsListRpc);
  const hubHostsAdd = useRpc(c.hubHostsAddRpc);
  const hubHostsRemove = useRpc(c.hubHostsRemoveRpc);
  const hubInspect = useRpc(c.hubInspectRpc);
  const hubPush = useRpc(c.hubPushRpc);
  const hubKitGet = useRpc(c.hubKitGetRpc);
  const hubKitPublish = useRpc(c.hubKitPublishRpc);
  const hubKitInit = useRpc(c.hubKitInitRpc);
  const hubPluginVersion = useRpc(c.hubPluginVersionRpc);
  return useMemo(() => {
    const handlers: Record<string, (input: any) => Promise<any>> = {
      [c.observationListRpc.name]: list,
      [c.hubHostsListRpc.name]: hubHostsList,
      [c.hubHostsAddRpc.name]: hubHostsAdd,
      [c.hubHostsRemoveRpc.name]: hubHostsRemove,
      [c.hubInspectRpc.name]: hubInspect,
      [c.hubPushRpc.name]: hubPush,
      [c.hubKitGetRpc.name]: hubKitGet,
      [c.hubKitPublishRpc.name]: hubKitPublish,
      [c.hubKitInitRpc.name]: hubKitInit,
      [c.hubPluginVersionRpc.name]: hubPluginVersion,
    };
    return (contract, input) => {
      const fn = handlers[contract.name];
      if (!fn) throw Error(`Unsupported client RPC: ${contract.name}`);
      return fn(input);
    };
  }, [
    list,
    hubHostsList,
    hubHostsAdd,
    hubHostsRemove,
    hubInspect,
    hubPush,
    hubKitGet,
    hubKitPublish,
    hubKitInit,
    hubPluginVersion,
  ]);
}
