import { terminalLabel, TERMINALS, type TerminalOption } from "../../shared/terminal";
import type { FilePurpose } from "../../shared/types";

export const MOCK_TOOL = "/Users/you/.local/bin/mintkeep";
export const MOCK_FIREFOX = "/Applications/Firefox.app";
export const MOCK_FOUND = ["terminal", "iterm"];
export const MOCK_TERMINALS: TerminalOption[] = [
  { id: "auto", label: "Automatic (Terminal)", found: true },
  ...TERMINALS.filter((t) => t.platforms.includes("darwin")).map((t) => ({ id: t.id, label: t.label, found: MOCK_FOUND.includes(t.id) })),
  { id: "custom", label: terminalLabel("custom"), found: true },
];
export const MOCK_DATA_DIR = "/Users/you/Library/Application Support/MintKeep";
export const MOCK_TEST_DATA_DIR = "/Users/you/mintkeep-test";
export const MOCK_CHOSEN: Record<FilePurpose, string> = {
  "aws-config": "~/aws-test/config",
  "aws-credentials": "~/aws-test/credentials",
  "aws-cli": "/usr/local/aws-cli/aws",
  firefox: "/Applications/Firefox Developer Edition.app",
};
export const MOCK_CONFIG_FILE = "~/aws-fixtures/config";
export const MOCK_CREDENTIALS_FILE = "~/aws-fixtures/credentials";

/** On made-up paths: "~/missing/…" has no folder, a trailing slash is a folder. */
export function mockAwsFileProblem(path: string): string | undefined {
  if (!/^(~[\\/]|\/|[A-Za-z]:[\\/]|\\\\)/.test(path)) return "Use a full path, e.g. ~/aws-test/config.";
  if (/[\\/]$/.test(path) || path === "~/aws-fixtures") return "That's a folder. Add the file name, e.g. …/config.";
  if (path.startsWith("~/missing/")) return "The folder ~/missing doesn't exist.";
  return undefined;
}

export const roleInVault = (text: string) =>
  text.replace(
    "role_arn = arn:aws:iam::777777777777:role/Admin\nsource_profile = dev-user\n",
    "mintkeep_role_arn = arn:aws:iam::777777777777:role/Admin\nmintkeep_source_profile = dev-user\ncredential_process = mintkeep credential-process --profile dev-admin\n",
  );

/** On made-up paths: "~/missing/…" isn't there, "…aws1" is CLI v1. */
export function mockToolProblem(awsCli: string | undefined, firefox: string | undefined): { field: "awsCli" | "firefox"; message: string } | undefined {
  const aws = (message: string) => ({ field: "awsCli" as const, message });
  if (awsCli === "") return aws("Choose the aws program.");
  if (firefox === "") return { field: "firefox", message: "Choose Firefox." };
  if (awsCli && !/^(~[\\/]|\/|[A-Za-z]:[\\/])/.test(awsCli)) return aws("Use a full path, e.g. /usr/local/bin/aws.");
  if (awsCli?.startsWith("~/missing/")) return aws("There's no program there, or it can't be run.");
  if (awsCli?.endsWith("aws1")) return aws("That's AWS CLI 1.29.0. MintKeep needs version 2.");
  if (firefox?.startsWith("~/missing/")) return { field: "firefox", message: "There's nothing at that path." };
}
