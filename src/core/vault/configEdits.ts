// Pure. All checks happen before anything is written.
import { appendSections, plan } from "../awsConfig/edit";
import { appRoleValues, credentialProcessCommand, exportedNameProblem, profileSection, vaultProgram, type ParsedProfiles } from "../awsConfig/profiles";
import type { ConfigEdit } from "../awsConfig/write";
import { isValidRegion, nameProblem } from "../../shared/sso";
import { accessKeysProblem, canBeSourceProfile, mfaSerialProblem, parseRoleInput, partitionProblem } from "../../shared/vault";
import type {
  ConfigErrorCode,
  CreateRoleProfileRequest,
  CreateRoleProfileResult,
  FailureOf,
  SaveAccessKeysRequest,
  SaveAccessKeysResult,
} from "../../shared/types";

type Failure = FailureOf<ConfigErrorCode>;
const fail = (code: ConfigErrorCode, message: string): Failure => ({ ok: false, code, message });

function newNameProblem(parsed: ParsedProfiles, name: string): Failure | undefined {
  const problem = nameProblem(name);
  if (problem) return fail("invalid", `Profile name: ${problem.toLowerCase()}.`);
  if (parsed.profiles.some((p) => p.name === name)) return fail("exists", `A profile named "${name}" already exists.`);
  const exported = exportedNameProblem(parsed, name);
  return exported ? fail("exists", `${exported}.`) : undefined;
}

const regionProblem = (region: string) => (isValidRegion(region) ? undefined : fail("invalid", `"${region}" isn't an AWS region, like eu-west-1.`));

/** The keys are only checked here. They go into the vault, not into this file. */
export function planAddAccessKeys(
  text: string,
  parsed: ParsedProfiles,
  req: SaveAccessKeysRequest,
  program: string,
): ConfigEdit<SaveAccessKeysResult> {
  return plan(text, () => {
    const failure = newNameProblem(parsed, req.name) ?? regionProblem(req.region);
    if (failure) return failure;
    const problem = accessKeysProblem(req) ?? mfaSerialProblem(req.mfaSerial || undefined) ?? partitionProblem(req);
    if (problem) return fail("invalid", `${problem}.`);
    const values: Record<string, string> = { credential_process: credentialProcessCommand(program, req.name), region: req.region };
    if (req.mfaSerial) values.mfa_serial = req.mfaSerial;
    return { text: appendSections(text, [{ name: profileSection(req.name), values }]), result: { ok: true, name: req.name } };
  });
}

/** MFA, if any, is on the source's session. On a vault source MintKeep assumes the role (`appRoleValues`). */
export function planCreateRoleProfile(text: string, parsed: ParsedProfiles, req: CreateRoleProfileRequest): ConfigEdit<CreateRoleProfileResult> {
  return plan(text, () => {
    const problem = newNameProblem(parsed, req.name) ?? regionProblem(req.region);
    if (problem) return problem;
    const role = parseRoleInput(req.roleArn);
    if ("problem" in role || role.roleArn !== req.roleArn.trim()) return fail("invalid", "The role must be an ARN like arn:aws:iam::123456789012:role/Admin.");
    const source = parsed.profiles.find((p) => p.name === req.sourceProfile);
    if (!source) return fail("not_found", `There's no profile "${req.sourceProfile}" to use as the source.`);
    if (!canBeSourceProfile(source)) return fail("invalid", `Profile "${source.name}" has no credentials to assume a role with.`);
    const own = source.vault || source.appRole
      ? appRoleValues(req.name, role.roleArn, source.name, vaultProgram(text, source.name))
      : { role_arn: role.roleArn, source_profile: source.name };
    const values = { ...own, region: req.region };
    return { text: appendSections(text, [{ name: profileSection(req.name), values }]), result: { ok: true, name: req.name } };
  });
}
