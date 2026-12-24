import { hubQuotaRpc } from "../shared/contracts-quota.ts";
import type { z } from "zod";
import { useMemo } from "react";
import * as pluginClient from "@getpaseo/plugin/client";
import * as c from "../shared/contracts.ts";
import { hubPushStartRpc, hubPushStatusRpc } from "../shared/contracts-push.ts";
import type { Rpc } from "../shared/remote-ops.ts";

const usePaseoHook: (() => unknown) | null =
  typeof (pluginClient as { usePaseo?: unknown }).usePaseo === "function"
    ? (pluginClient as unknown as { usePaseo: () => unknown }).usePaseo
    : null;

type Handlers = Record<string, (input: never) => Promise<unknown>>;

function bindDispatcher(handlers: Handlers): Rpc {
  // Each SDK handler is bound to the input and output schemas of its named contract.
  return (contract, input) => {
    const fn = handlers[contract.name];
    if (!fn) throw Error(`Unsupported client RPC: ${contract.name}`);
    const invoke = fn as (value: typeof input) => Promise<z.output<typeof contract.output>>;
    return invoke(input);
  };
}

interface BoundRpcDispatcher {
  dispatcher: Rpc;
  handlers: Handlers;
}

const HOST_RPC_CACHE = new WeakMap<object, BoundRpcDispatcher>();
const DEFAULT_TEST_HOST_KEY = {};

function getOrCreateHostDispatcher(
  hostKey: object,
  nextHandlers: Handlers,
): Rpc {
  let entry = HOST_RPC_CACHE.get(hostKey);
  if (!entry) {
    const handlers: Handlers = { ...nextHandlers };
    const dispatcher = bindDispatcher(handlers);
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
  const hubQuota = pluginClient.useRpc(hubQuotaRpc);
  const hubPush = pluginClient.useRpc(c.hubPushRpc);
  const hubPushStart = pluginClient.useRpc(hubPushStartRpc);
  const hubPushStatus = pluginClient.useRpc(hubPushStatusRpc);
  const hubKitGet = pluginClient.useRpc(c.hubKitGetRpc);
  const hubKitPublish = pluginClient.useRpc(c.hubKitPublishRpc);
  const hubKitInit = pluginClient.useRpc(c.hubKitInitRpc);
  const hubPluginVersion = pluginClient.useRpc(c.hubPluginVersionRpc);
  const uiHook = (globalThis as { __uiHook?: { rpcIdentity?: object } }).__uiHook;
  const effectiveHostKey: object | null =
    hostObj ?? (uiHook && typeof uiHook === "object" ? (uiHook.rpcIdentity ?? DEFAULT_TEST_HOST_KEY) : null);

  return useMemo(() => {
    const handlers: Handlers = {
      [c.observationListRpc.name]: list,
      [c.hubHostsListRpc.name]: hubHostsList,
      [c.hubHostsAddRpc.name]: hubHostsAdd,
      [c.hubHostsRemoveRpc.name]: hubHostsRemove,
      [c.hubInspectRpc.name]: hubInspect,
      [hubQuotaRpc.name]: hubQuota,
      [c.hubPushRpc.name]: hubPush,
      [hubPushStartRpc.name]: hubPushStart,
      [hubPushStatusRpc.name]: hubPushStatus,
      [c.hubKitGetRpc.name]: hubKitGet,
      [c.hubKitPublishRpc.name]: hubKitPublish,
      [c.hubKitInitRpc.name]: hubKitInit,
      [c.hubPluginVersionRpc.name]: hubPluginVersion,
    };
    if (effectiveHostKey) {
      return getOrCreateHostDispatcher(effectiveHostKey, handlers);
    }
    return bindDispatcher(handlers);
  }, [
    effectiveHostKey,
    list,
    hubHostsList,
    hubHostsAdd,
    hubHostsRemove,
    hubInspect,
    hubQuota,
    hubPush,
    hubPushStart,
    hubPushStatus,
    hubKitGet,
    hubKitPublish,
    hubKitInit,
    hubPluginVersion,
  ]);
}
