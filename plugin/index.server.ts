import { hubQuotaRpc } from "./shared/contracts-quota.ts";
import { personalAgentInvokeRpc, personalAgentsListRpc } from "./shared/contracts-invoke.ts";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { policySettings, workerTargetSettings } from "./shared/settings.ts";
import * as c from "./shared/contracts.ts";
import { hubPushStartRpc, hubPushStatusRpc } from "./shared/contracts-push.ts";
import { EnrollmentLeaseCoordinator, HostOverrideStore, ObservationStore } from "./server/coordinator.ts";
import { HubManager } from "./server/hub-manager.ts";
import { PersonalAgentInvoker } from "./server/personal-agent-invoke.ts";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(policySettings);
  server.registerSettings(workerTargetSettings);
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore();
  const overrideStore = new HostOverrideStore();
  const hub = new HubManager({ leases, store, overrideStore, settings });
  const invoker = new PersonalAgentInvoker();
  const cleanups: Array<() => void> = [];

  if (typeof server.addHook === "function") {
    cleanups.push(
      server.addHook("workspace.create.after", async (_payload, ctx) => {
        hub.bindRuntime(ctx.paseo);
      }),
    );
    cleanups.push(
      server.addHook("agent.create.after", async (_payload, ctx) => {
        hub.bindRuntime(ctx.paseo);
      }),
    );
  }

  server.handle(c.leaseClaimRpc, (q) => leases.claim(q));
  server.handle(c.leaseRenewRpc, (q) => leases.renew(q));
  server.handle(c.leaseReleaseRpc, (q) => leases.release(q));
  server.handle(c.observationRecordRpc, (q, ctx) => {
    hub.bindRuntime(ctx.paseo);
    return store.record(q);
  });
  server.handle(c.observationListRpc, (_q, ctx) => {
    hub.bindRuntime(ctx.paseo);
    return store.list();
  });
  server.handle(c.hubHostsListRpc, (q, ctx) => hub.listHosts(ctx.paseo, q));
  server.handle(c.hubHostsAddRpc, (q, ctx) => hub.addHost(ctx.paseo, q));
  server.handle(c.hubHostsRemoveRpc, (q, ctx) => hub.removeHost(ctx.paseo, q));
  server.handle(c.hubInspectRpc, (q, ctx) => hub.inspectHost(ctx.paseo, q));
  server.handle(hubQuotaRpc, (q, ctx) => hub.deviceQuota(ctx.paseo, q));
  server.handle(c.hubPushRpc, (q, ctx) => hub.pushHost(ctx.paseo, q));
  server.handle(hubPushStartRpc, (q, ctx) => hub.startPushHost(ctx.paseo, q));
  server.handle(hubPushStatusRpc, (q, ctx) => hub.getPushHostStatus(ctx.paseo, q));
  server.handle(c.hubKitGetRpc, (q, ctx) => hub.getKit(ctx.paseo, q));
  server.handle(c.hubKitPublishRpc, (q, ctx) => hub.publishKit(ctx.paseo, q));
  server.handle(c.hubKitInitRpc, (q, ctx) => hub.initKit(ctx.paseo, q));
  server.handle(c.hubPluginVersionRpc, (q, ctx) => hub.checkPluginVersion(ctx.paseo, q));
  server.handle(personalAgentsListRpc, (_q, ctx) => invoker.list(ctx.paseo));
  server.handle(personalAgentInvokeRpc, (q, ctx) => invoker.invoke(ctx.paseo, q));

  return () => {
    for (const off of cleanups) {
      try {
        off();
      } catch {
        // Ignore hook cleanup failure on teardown.
      }
    }
    invoker.dispose();
    hub.dispose();
    leases.clear();
  };
}
