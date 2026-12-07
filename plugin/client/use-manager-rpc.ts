import { useMemo } from "react";
import * as pluginClient from "@getpaseo/plugin/client";
import * as c from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";

const usePaseoHook: (() => unknown) | null =
  typeof (pluginClient as { usePaseo?: unknown }).usePaseo === "function"
    ? (pluginClient as unknown as { usePaseo: () => unknown }).usePaseo
    : null;

interface BoundRpcDispatcher {
  dispatcher: Rpc;
  handlers: Record<string, (input: any) => Promise<any>>;
}

const HOST_RPC_CACHE = new WeakMap<object, BoundRpcDispatcher>();
const DEFAULT_TEST_HOST_KEY = {};

function getOrCreateHostDispatcher(
  hostKey: object,
  nextHandlers: Record<string, (input: any) => Promise<any>>,
): Rpc {
  let entry = HOST_RPC_CACHE.get(hostKey);
  if (!entry) {
    const handlers: Record<string, (input: any) => Promise<any>> = { ...nextHandlers };
    const dispatcher: Rpc = (contract, input) => {
      const fn = handlers[contract.name];
      if (!fn) throw Error(`Unsupported client RPC: ${contract.name}`);
      return fn(input);
    };
    (dispatcher as { __observerRpcIdentity?: object }).__observerRpcIdentity = hostKey;
    entry = { dispatcher, handlers };
    HOST_RPC_CACHE.set(hostKey, entry);
  } else {
    Object.assign(entry.handlers, nextHandlers);
  }
  return entry.dispatcher;
}

/** The SDK hook binds one contract per call; expose an injectable dispatcher for client-facing Hub RPCs. */
export function useManagerRpc(): Rpc {
  let hostObj: object | null = null;
  if (usePaseoHook) {
    try {
      const ctx = usePaseoHook();
      if (ctx && (typeof ctx === "object" || typeof ctx === "function")) {
        hostObj = ctx as object;
      }
    } catch {
      hostObj = null;
    }
  }
  const list = pluginClient.useRpc(c.observationListRpc);
  const hubHostsList = pluginClient.useRpc(c.hubHostsListRpc);
  const hubHostsAdd = pluginClient.useRpc(c.hubHostsAddRpc);
  const hubHostsRemove = pluginClient.useRpc(c.hubHostsRemoveRpc);
  const hubInspect = pluginClient.useRpc(c.hubInspectRpc);
  const hubPush = pluginClient.useRpc(c.hubPushRpc);
  const hubKitGet = pluginClient.useRpc(c.hubKitGetRpc);
  const hubKitPublish = pluginClient.useRpc(c.hubKitPublishRpc);
  const hubKitInit = pluginClient.useRpc(c.hubKitInitRpc);
  const hubPluginVersion = pluginClient.useRpc(c.hubPluginVersionRpc);
  const uiHook = (globalThis as { __uiHook?: { rpcIdentity?: object } }).__uiHook;
  const effectiveHostKey: object | null =
    hostObj ?? (uiHook && typeof uiHook === "object" ? (uiHook.rpcIdentity ?? DEFAULT_TEST_HOST_KEY) : null);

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
    if (effectiveHostKey) {
      return getOrCreateHostDispatcher(effectiveHostKey, handlers);
    }
    return (contract, input) => {
      const fn = handlers[contract.name];
      if (!fn) throw Error(`Unsupported client RPC: ${contract.name}`);
      return fn(input);
    };
  }, [
    effectiveHostKey,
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
