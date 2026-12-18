// The backend puts the text on the clipboard. The UI never sees the credentials.

export type EnvShell = "posix" | "fish" | "powershell" | "cmd";

export const ENV_SHELLS: { id: EnvShell; label: string }[] = [
  { id: "posix", label: "bash / zsh" },
  { id: "fish", label: "fish" },
  { id: "powershell", label: "PowerShell" },
  { id: "cmd", label: "Command Prompt" },
];

export const isEnvShell = (v: unknown): v is EnvShell => ENV_SHELLS.some((s) => s.id === v);


export const defaultEnvShell = (platform: string): EnvShell => (platform === "win32" ? "powershell" : "posix");

export interface EnvCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  /** ISO 8601. */
  expiration?: string;
}

/** Variables that would win over (or mix with) the copied credentials: cleared first. */
const CLEARED = ["AWS_PROFILE", "AWS_DEFAULT_PROFILE"];

/** AWS key material and region names never contain quotes, but they're quoted anyway. */
export function envCommands(creds: EnvCredentials, region: string | undefined, shell: EnvShell, extra: [string, string][] = []): string {
  const vars: [string, string][] = [
    ["AWS_ACCESS_KEY_ID", creds.accessKeyId],
    ["AWS_SECRET_ACCESS_KEY", creds.secretAccessKey],
    ["AWS_SESSION_TOKEN", creds.sessionToken],
  ];
  // Read by the AWS SDKs, so tools can tell when to ask for new credentials.
  if (creds.expiration) vars.push(["AWS_CREDENTIAL_EXPIRATION", creds.expiration]);
  if (region) vars.push(["AWS_REGION", region], ["AWS_DEFAULT_REGION", region]);
  vars.push(...extra);
  const sq = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
  const lines = {
    posix: () => [...CLEARED.map((k) => `unset ${k}`), ...vars.map(([k, v]) => `export ${k}=${sq(v)}`)],
    fish: () => [...CLEARED.map((k) => `set -e ${k}`), ...vars.map(([k, v]) => `set -gx ${k} ${sq(v)}`)],
    powershell: () => [
      ...CLEARED.map((k) => `Remove-Item Env:${k} -ErrorAction SilentlyContinue`),
      ...vars.map(([k, v]) => `$Env:${k} = "${v.replace(/[`"$]/g, "`$&")}"`),
    ],
    cmd: () => [...CLEARED.map((k) => `set ${k}=`), ...vars.map(([k, v]) => `set "${k}=${v}"`)],
  }[shell]();
  return lines.join("\n") + "\n";
}
