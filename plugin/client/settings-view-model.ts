import type { HubKitGetOutput } from "../shared/contracts.ts";

export function countKitOrigins(kit: HubKitGetOutput | null) {
  if (!kit) {
    return {
      inherited: 0,
      override: 0,
      hidden: 0,
      privateOrOverrideRoles: 0,
      privateOrOverrideSkills: 0,
    };
  }
  let inherited = 0;
  let override = 0;
  let privateOrOverrideRoles = 0;
  let privateOrOverrideSkills = 0;

  for (const p of kit.profiles) {
    const o = kit.profileOrigins?.[p.id];
    if (o === "upstream") inherited++;
    else if (o === "override") {
      override++;
      privateOrOverrideRoles++;
    } else if (o === "private") {
      privateOrOverrideRoles++;
    }
  }
  for (const s of kit.skills) {
    if (s.origin === "upstream") inherited++;
    else if (s.origin === "override") {
      override++;
      privateOrOverrideSkills++;
    } else if (s.origin === "private") {
      privateOrOverrideSkills++;
    }
  }
  const hidden = (kit.disabledUpstreamProfiles?.length ?? 0) + (kit.disabledUpstreamSkills?.length ?? 0);
  return {
    inherited,
    override,
    hidden,
    privateOrOverrideRoles,
    privateOrOverrideSkills,
  };
}
