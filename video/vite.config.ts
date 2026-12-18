// The app's UI with the mock Api, on the launch video's own demo data (video/fixtures).
import { fileURLToPath } from "node:url";
import { mergeConfig, type Plugin } from "vite";
import app from "../vite.config";

const demoData: Plugin = {
  name: "demo-data",
  enforce: "pre",
  resolveId(source) {
    const m = /\/tests\/fixtures\/(aws-config|aws-credentials|meta\.json)(\?raw)$/.exec(source);
    return m ? fileURLToPath(new URL(`./fixtures/${m[1]}`, import.meta.url)) + m[2] : undefined;
  },
  // Names that read well in the import. And the mock's made-up folder, shown as the folder a user has.
  transform(code, id) {
    if (/\/fixtures\/imports\/.*\?raw$/.test(id)) return code.replaceAll("gr-", "payments-");
    return id.endsWith("/api/mockMachine.ts") ? code.replaceAll("~/aws-fixtures", "~/.aws") : undefined;
  },
};

export default mergeConfig(app, { plugins: [demoData] });
