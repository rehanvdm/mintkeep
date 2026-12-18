import type { DetectedCli } from "../awsCli";
import type { ParsedProfiles } from "../awsConfig";
import { credentialTarget, profileCredentials } from "../console";
import { getScopedCredentials, scopedCliProblem, stsRegion } from "../sts";
import type { AgentsDeps, ScopeResult } from "./index";

export function createScoping(d: {
  getCli(): Promise<DetectedCli>;
  loadProfiles(): Promise<ParsedProfiles>;
  vaultCredentials: Parameters<typeof profileCredentials>[1]["vaultCredentials"];
  now(): number;
}): Pick<AgentsDeps, "scopeCredentials" | "scopedCliProblem"> {
  const scopedCliOk = new WeakSet<object>();
  return {
    /** At most `seconds` and never past the profile's session. Nothing here is logged. */
    async scopeCredentials(name: string, o: { policy?: string; seconds: number; description: string }): Promise<ScopeResult> {
      const [parsed, c] = await Promise.all([d.loadProfiles(), d.getCli()]);
      const target = credentialTarget(name, { profiles: parsed.profiles, cli: c }, "Scoped credentials");
      if (!target.ok) return target;
      const source = await profileCredentials(target.profile, { profiles: parsed.profiles, vaultCredentials: d.vaultCredentials }, target.cli);
      if (!source.ok) return source;
      const { accessKeyId, secretAccessKey, sessionToken, expiration } = source.creds;
      const sessionLeft = expiration ? Math.floor((Date.parse(expiration) - d.now()) / 1000) - 30 : o.seconds;
      const seconds = Math.min(o.seconds, sessionLeft);
      if (seconds < 1) return { ok: false, code: "sts_failed", message: `The session of "${name}" is about to end. Start it again in MintKeep.` };
      return getScopedCredentials(target.cli, { accessKeyId, secretAccessKey, sessionToken }, {
        region: stsRegion(target.profile.region, target.profile.partition),
        ...(o.policy ? { policy: o.policy } : {}),
        seconds,
        description: o.description,
      });
    },
    async scopedCliProblem() {
      const { cli } = await d.getCli();
      if (!cli || scopedCliOk.has(cli)) return undefined;
      const problem = await scopedCliProblem(cli);
      // Only a yes is kept: an update to the CLI while the app runs is seen at the next request.
      if (!problem) scopedCliOk.add(cli);
      return problem;
    },
  };
}
