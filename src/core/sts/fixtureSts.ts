// Fake STS / IAM answers of the AWS CLI, shared by the stub `aws` (tests, fixture mode) and the UI mock so they
// behave the same. Never talks to AWS. Pure: argv + the call's env in, a CLI result out.
//   access key ID containing INVALID → InvalidClientTokenId     containing NOMFA → no MFA devices
//   --token-code 999999 → wrong MFA code                         containing DENY  → GetFederationToken denied
//   containing GOVCLOUD / CHINA → keys of that partition: only valid with a us-gov-* / cn-* --region (and other
//   long-term keys only outside them), like real AWS. ARNs use the partition of --region.
//   `account get-account-information`: FIXTURE_ACCOUNT_NAME; AccessDenied for keys containing DENY, or when the
//   call's env has MINTKEEP_FIXTURE_ACCOUNT_DENY (the mock's ?account=deny).
//   `sts get-scoped-credentials`: temporary keys only (ASIA…); AccessDenied for keys containing DENY or with
//   MINTKEEP_FIXTURE_SCOPED_DENY in the env (no sts:GetScopedCredentials); a policy that isn't JSON →
//   MalformedPolicyDocument; MINTKEEP_FIXTURE_SCOPED_OLD → the CLI is too old for the command.
//   `sts assume-role`: temporary keys (ASIA…) with --duration-seconds over 3600 → the role-chaining ValidationError.
import { partitionForRegion } from "../../shared/consoleUrl";
import type { RunResult } from "../awsCli";
import type { Env } from "../env";

export const FIXTURE_ACCOUNT = "777777777777";
export const WRONG_MFA_CODE = "999999";
export const FIXTURE_ACCOUNT_NAME = "shared-services";

const ok = (body: unknown): RunResult => ({ code: 0, stdout: JSON.stringify(body, null, 4) + "\n", stderr: "" });
const err = (code: string, op: string, message: string): RunResult => ({
  code: 254,
  stdout: "",
  stderr: `\nAn error occurred (${code}) when calling the ${op} operation: ${message}\n`,
});

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** "AKIAFIXTUREFAKE00003" → "user-00003": a stable fake user name per key. */
const userFor = (keyId: string) => `user-${keyId.slice(-5).toLowerCase()}`;

function temp(prefix: string, now: number, seconds: number) {
  return {
    AccessKeyId: `ASIA${prefix}FAKE0000001`.slice(0, 20),
    SecretAccessKey: `${prefix.toLowerCase()}-fake-secret`,
    SessionToken: `${prefix.toLowerCase()}-fake-session-token`,
    Expiration: new Date(now + seconds * 1000).toISOString().replace(/\.\d+Z$/, "+00:00"),
  };
}

/** undefined for other commands. */
export function fixtureStsRun(argv: string[], env: Env, now: number): RunResult | undefined {
  const cmd = argv.filter((a) => !a.startsWith("--")).slice(0, 2).join(" ");
  const ops: Record<string, string> = {
    "sts get-caller-identity": "GetCallerIdentity",
    "iam list-mfa-devices": "ListMFADevices",
    "sts get-session-token": "GetSessionToken",
    "sts get-federation-token": "GetFederationToken",
    "account get-account-information": "GetAccountInformation",
    "sts get-scoped-credentials": "GetScopedCredentials",
    "sts assume-role": "AssumeRole",
  };
  if (cmd === "sts get-scoped-credentials" && env.MINTKEEP_FIXTURE_SCOPED_OLD) {
    return { code: 252, stdout: "", stderr: "\naws: [ERROR]: argument operation: Invalid choice, valid choices are: assume-role | get-session-token\n" };
  }
  const op = ops[cmd];
  if (!op) return undefined;
  if (argv.includes("--generate-cli-skeleton")) return ok({});
  const keyId = env.AWS_ACCESS_KEY_ID;
  if (!keyId || !env.AWS_SECRET_ACCESS_KEY) {
    return { code: 253, stdout: "", stderr: "\nUnable to locate credentials. You can configure credentials by running \"aws configure\".\n" };
  }
  const invalid = () => err("InvalidClientTokenId", op, "The security token included in the request is invalid.");
  if (/INVALID/.test(keyId)) return invalid();
  const partition = partitionForRegion(flag(argv, "--region"));
  const keyPartition = /GOVCLOUD/.test(keyId) ? "aws-us-gov" : /CHINA/.test(keyId) ? "aws-cn" : "aws";
  if (keyId.startsWith("AKIA") && keyPartition !== partition) return invalid();
  const arn = (rest: string) => `arn:${partition}:${rest}`;
  const user = userFor(keyId);
  const seconds = Number(flag(argv, "--duration-seconds") ?? 3600);

  switch (cmd) {
    case "account get-account-information":
      if (/DENY/.test(keyId) || env.MINTKEEP_FIXTURE_ACCOUNT_DENY) {
        return err("AccessDeniedException", op, `User: ${arn(`sts::${FIXTURE_ACCOUNT}:assumed-role/stub/${user}`)} is not authorized to perform: account:GetAccountInformation`);
      }
      return ok({ AccountId: FIXTURE_ACCOUNT, AccountName: FIXTURE_ACCOUNT_NAME, AccountCreatedDate: "2020-01-01T00:00:00+00:00" });
    case "sts get-caller-identity":
      return keyId.startsWith("ASIA")
        ? ok({ UserId: "AROASTUBFAKE", Account: FIXTURE_ACCOUNT, Arn: arn(`sts::${FIXTURE_ACCOUNT}:assumed-role/stub/${user}`) })
        : ok({ UserId: "AIDASTUBFAKE", Account: FIXTURE_ACCOUNT, Arn: arn(`iam::${FIXTURE_ACCOUNT}:user/${user}`) });
    case "iam list-mfa-devices":
      return ok({ MFADevices: /NOMFA/.test(keyId) ? [] : [{ UserName: user, SerialNumber: arn(`iam::${FIXTURE_ACCOUNT}:mfa/${user}`) }] });
    case "sts get-session-token": {
      const code = flag(argv, "--token-code");
      if (flag(argv, "--serial-number") && !code) return err("ValidationError", op, "--token-code is required with --serial-number");
      if (code === WRONG_MFA_CODE) return err("AccessDenied", op, "MultiFactorAuthentication failed with invalid MFA one time pass code.");
      return ok({ Credentials: temp("SESS", now, seconds) });
    }
    case "sts assume-role": {
      const code = flag(argv, "--token-code");
      if (code === WRONG_MFA_CODE) return err("AccessDenied", op, "MultiFactorAuthentication failed with invalid MFA one time pass code.");
      if (/DENY/.test(keyId)) return err("AccessDenied", op, `User: ${arn(`iam::${FIXTURE_ACCOUNT}:user/${user}`)} is not authorized to perform: sts:AssumeRole`);
      if (keyId.startsWith("ASIA") && seconds > 3600) {
        return err("ValidationError", op, "The requested DurationSeconds exceeds the 1 hour session limit for roles assumed by role chaining.");
      }
      return ok({ Credentials: temp("ROLE", now, seconds), AssumedRoleUser: { Arn: arn(`sts::${FIXTURE_ACCOUNT}:assumed-role/stub/${flag(argv, "--role-session-name") ?? user}`) } });
    }
    case "sts get-scoped-credentials": {
      if (!keyId.startsWith("ASIA") || !env.AWS_SESSION_TOKEN) {
        return err("InvalidSubjectCredentials", op, "GetScopedCredentials needs temporary security credentials.");
      }
      if (/DENY/.test(keyId) || env.MINTKEEP_FIXTURE_SCOPED_DENY) {
        return err("AccessDenied", op, `User: ${arn(`sts::${FIXTURE_ACCOUNT}:assumed-role/stub/${user}`)} is not authorized to perform: sts:GetScopedCredentials`);
      }
      const policy = flag(argv, "--policy");
      if (policy !== undefined) {
        try {
          JSON.parse(policy);
        } catch {
          return err("MalformedPolicyDocument", op, "Syntax errors in policy.");
        }
      }
      return ok({
        Credentials: temp("SCOP", now, seconds),
        ScopedPoliciesCount: policy ? 1 : 0,
        SessionInfo: { ScopedSessionId: `AROASTUBFAKE:${user}`, Arn: arn(`sts::${FIXTURE_ACCOUNT}:assumed-role/stub/${user}`) },
      });
    }
    default: {
      if (/DENY/.test(keyId)) return err("AccessDenied", op, `User: ${arn(`iam::${FIXTURE_ACCOUNT}:user/${user}`)} is not authorized to perform: sts:GetFederationToken`);
      const name = flag(argv, "--name") ?? user;
      return ok({
        Credentials: temp("FEDR", now, seconds),
        FederatedUser: { FederatedUserId: `${FIXTURE_ACCOUNT}:${name}`, Arn: arn(`sts::${FIXTURE_ACCOUNT}:federated-user/${name}`) },
      });
    }
  }
}
