// Pages the app may open in the browser from Settings: a fixed list, so the UI can't ask for any URL.
import { ISSUES_URL } from "./agentActions";

export const HELP_LINKS = {
  "aws-cli-install": "https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html",
  "firefox-download": "https://www.mozilla.org/firefox/new/",
  "firefox-container-addon": "https://addons.mozilla.org/firefox/addon/open-url-in-container/",
  "firefox-containers": "https://addons.mozilla.org/firefox/addon/multi-account-containers/",
  docs: "https://mintkeep.dev/docs/",
  "tools-docs": "https://mintkeep.dev/docs/cli-tools/",
  "github-token": "https://github.com/settings/tokens/new?description=MintKeep&scopes=repo,read:org,workflow,gist",
  "doppler-token": "https://dashboard.doppler.com/workplace",
  "depot-token": "https://depot.dev/settings",
  "new-issue": `${ISSUES_URL}/new`,
} as const;

export type HelpLink = keyof typeof HELP_LINKS;

export const isHelpLink = (v: unknown): v is HelpLink => typeof v === "string" && Object.hasOwn(HELP_LINKS, v);
