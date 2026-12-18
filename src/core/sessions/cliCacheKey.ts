// Which file in the AWS CLI's credential cache belongs to a profile. The CLI caches the temporary
// credentials of SSO and assume-role profiles in `~/.aws/cli/cache/<sha1>.json`; the file name is botocore's hash
// of the request arguments, so it can be worked out from the profile's config. No hashing here, so this file stays
// browser-safe.
import { sectionValues, type IniDocument } from "../awsConfig/ini";
import { profileSection, sessionSection } from "../awsConfig/profiles";

/** Python's `json.dumps(obj, sort_keys=True, separators=…)` for flat objects of strings and integers. */
export function pythonJson(obj: Record<string, string | number>, compact: boolean): string {
  const [item, key] = compact ? [",", ":"] : [", ", ": "];
  // ensure_ascii=True: everything outside ASCII becomes \uXXXX (UTF-16 code units, like Python).
  const str = (s: string) => JSON.stringify(s).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const parts = Object.keys(obj)
    .sort()
    .map((k) => `${str(k)}${key}${typeof obj[k] === "number" ? String(obj[k]) : str(obj[k] as string)}`);
  return `{${parts.join(item)}}`;
}

/**
 * The string botocore hashes for a profile's cache file, or undefined when the CLI doesn't cache its credentials
 * (static keys, credential_process, …) or the config is incomplete.
 *   SSO:         json.dumps({startUrl, roleName, accountId[, sessionName]}, sort_keys=True, separators=(',', ':'))
 *   assume-role: json.dumps({RoleArn[, RoleSessionName][, ExternalId][, SerialNumber][, DurationSeconds]}, sort_keys=True)
 */
export function cliCacheKeyInput(doc: IniDocument, profile: string): string | undefined {
  const values = (name: string) => {
    const merged: Record<string, string> = {};
    for (const s of doc.sections) if (s.name === name) Object.assign(merged, sectionValues(s));
    return Object.keys(merged).length ? merged : undefined;
  };
  const c = values(profileSection(profile));
  if (!c) return undefined;
  if (c.sso_session || c.sso_start_url) {
    if (!c.sso_account_id || !c.sso_role_name) return undefined;
    if (c.sso_session) {
      const startUrl = values(sessionSection(c.sso_session))?.sso_start_url;
      if (!startUrl) return undefined;
      return pythonJson({ startUrl, roleName: c.sso_role_name, accountId: c.sso_account_id, sessionName: c.sso_session }, true);
    }
    return pythonJson({ startUrl: c.sso_start_url!, roleName: c.sso_role_name, accountId: c.sso_account_id }, true);
  }
  if (c.role_arn && !c.web_identity_token_file) {
    const args: Record<string, string | number> = { RoleArn: c.role_arn };
    if (c.role_session_name) args.RoleSessionName = c.role_session_name;
    if (c.external_id) args.ExternalId = c.external_id;
    if (c.mfa_serial) args.SerialNumber = c.mfa_serial;
    if (c.duration_seconds) {
      const n = Number(c.duration_seconds);
      if (!Number.isInteger(n)) return undefined;
      args.DurationSeconds = n;
    }
    return pythonJson(args, false);
  }
  return undefined;
}
