import { BlockList, isIP } from "node:net";

// Public outbound HTTPS destinations (such as OIDC discovery/token endpoints)
// must resolve to public unicast addresses only. Exclude special-purpose and
// transition networks even when some individual allocations are routable.
const nonPublicIpv4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  nonPublicIpv4.addSubnet(network, prefix);
}

const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");
const nonPublicIpv6 = new BlockList();
nonPublicIpv6.addSubnet("2001::", 23, "ipv6");
nonPublicIpv6.addSubnet("2001:db8::", 32, "ipv6");
nonPublicIpv6.addSubnet("2002::", 16, "ipv6");
nonPublicIpv6.addSubnet("3fff::", 20, "ipv6");

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !nonPublicIpv4.check(address);
  return family === 6 && globalIpv6.check(address, "ipv6") && !nonPublicIpv6.check(address, "ipv6");
}
