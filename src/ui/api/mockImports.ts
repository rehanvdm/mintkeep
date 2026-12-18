// `?imports=1` turns these on.
import importsSecrets from "../../../tests/fixtures/imports/app-secrets.json?raw";
import leappWorkspace from "../../../tests/fixtures/imports/leapp-workspace.json?raw";
import { createImportActions, type ImportDeps } from "../../core/imports/actions";
import { parseLeappWorkspace, planAwsVault, planLeapp } from "../../core/imports/plans";
import { grantedReader, leappKey, type AppSecrets } from "../../core/imports/sources";
import type { ImportSource } from "../../shared/types";
import type { MockLog } from "./mockLog";

export { default as importsConfig } from "../../../tests/fixtures/imports/aws-config?raw";

/** As in tests/stubs/aws-vault.ts. */
const STORED = ["av-ops", "av-ci"];

export function createMockImports({ on, log, ...deps }: Pick<ImportDeps, "importKeys" | "moveSso" | "hold"> & { on: boolean; log: MockLog }) {
  const done: ImportSource[] = [];
  const hidden: ImportSource[] = [];
  const appSecrets: AppSecrets = {
    get: async (service, name) => (on ? ((JSON.parse(importsSecrets) as Record<string, Record<string, string>>)[service]?.[name] ?? null) : null),
  };
  return createImportActions({
    ...deps,
    readers: {
      "aws-vault": {
        found: async () => on,
        plan: async (t, only) => (on ? planAwsVault(t, STORED, only) : { problem: "MintKeep can't find aws-vault on this computer." }),
        key: async (name) => ({ accessKeyId: `AKIAFIXTUREVAULT000${STORED.indexOf(name) + 1}`, secretAccessKey: `fixture-aws-vault-secret-${name}` }),
      },
      granted: grantedReader(appSecrets),
      leapp: {
        found: async () => on,
        plan: async (t, only) => planLeapp(t, parseLeappWorkspace(leappWorkspace)!, [], only),
        key: (sessionId) => leappKey(appSecrets, sessionId),
      },
    },
    read: async () => ({ configText: log.configText, credentialsText: log.credentialsText }),
    done: async () => done,
    markDone: async (source) => void done.push(source),
    hidden: async () => hidden,
    hide: async (source) => void hidden.push(source),
  });
}
