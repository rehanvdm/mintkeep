import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import configText from "../../../../tests/fixtures/aws-config?raw";
import credentialsText from "../../../../tests/fixtures/aws-credentials?raw";
import { parseProfiles } from "../../../core/awsConfig/profiles";
import type { SsoAccount, SsoSessionSummary } from "../../../shared/types";
import SsoAccountPicker from "./SsoAccountPicker.vue";
import { selectionProblems, selectionToProfiles, type Selection } from "./selection";

const { profiles } = parseProfiles(configText, credentialsText);
const session: SsoSessionSummary = {
  name: "acme",
  startUrl: "https://acme.awsapps.com/start",
  region: "eu-west-1",
  login: { status: "signed-in", expiresAt: "2026-11-11T20:00:00Z" },
  profileCount: 4,
};
const accounts: SsoAccount[] = [
  { accountId: "111111111111", accountName: "production", roles: ["AdministratorAccess", "Billing"] },
  { accountId: "666666666666", accountName: "Prod", roles: ["Billing"] },
  { accountId: "333333333333", accountName: "legacy", roles: ["Developer", "Viewer"] },
];

function mountPicker(selection: Selection = {}) {
  const w = mount(SsoAccountPicker, {
    props: {
      accounts,
      profiles,
      session,
      modelValue: selection,
      problems: selectionProblems(selection, profiles.map((p) => p.name)),
      "onUpdate:modelValue": (v: Selection) => w.setProps({ modelValue: v, problems: selectionProblems(v, profiles.map((p) => p.name)) }),
    },
  });
  return w;
}
const roleRow = (w: ReturnType<typeof mountPicker>, id: string, role: string) => w.find(`[data-account="${id}"] [data-role="${role}"]`);
const selection = (w: ReturnType<typeof mountPicker>) => w.props("modelValue") as Selection;

describe("SsoAccountPicker", () => {
  it("locks roles that already have a profile for this session", () => {
    const w = mountPicker();
    expect(roleRow(w, "111111111111", "AdministratorAccess").find('[data-testid="role-existing"]').text()).toBe("Added as prod-admin");
    expect(roleRow(w, "111111111111", "AdministratorAccess").find('[data-testid="role-checkbox"]').attributes()).toHaveProperty("disabled");
    // legacy-sso uses the same account/role but a different portal: not a duplicate.
    expect(roleRow(w, "333333333333", "Developer").find('[data-testid="role-existing"]').exists()).toBe(false);
  });

  it("ticking suggests unique names; unticking removes", async () => {
    const w = mountPicker();
    await roleRow(w, "111111111111", "Billing").find('[data-testid="role-checkbox"]').trigger("click");
    await roleRow(w, "666666666666", "Billing").find('[data-testid="role-checkbox"]').trigger("click");
    expect(selection(w)).toEqual({ "111111111111:Billing": "production-billing", "666666666666:Billing": "prod-billing" });
    await roleRow(w, "111111111111", "Billing").find('[data-testid="role-checkbox"]').trigger("click");
    expect(Object.keys(selection(w))).toEqual(["666666666666:Billing"]);
  });

  it("select all skips existing roles and keeps names unique", async () => {
    const w = mountPicker();
    await w.find('[data-testid="account-filter"]').setValue("billing");
    await w.find('[data-testid="select-all"]').trigger("click");
    expect(selection(w)).toEqual({ "111111111111:Billing": "production-billing", "666666666666:Billing": "prod-billing" });
    expect(w.find('[data-testid="select-all"]').text()).toBe("Clear");
  });

  it("shows name problems next to the row", async () => {
    const w = mountPicker({ "333333333333:Developer": "prod-admin", "333333333333:Viewer": "dup", "111111111111:Billing": "dup" });
    await nextTick();
    expect(roleRow(w, "333333333333", "Developer").find('[data-testid="role-problem"]').text()).toBe("A profile with this name already exists");
    expect(roleRow(w, "333333333333", "Viewer").find('[data-testid="role-problem"]').text()).toBe("Used twice in this list");
    await roleRow(w, "333333333333", "Viewer").find('[data-testid="role-profile-name"]').setValue("legacy-viewer");
    expect(selection(w)["333333333333:Viewer"]).toBe("legacy-viewer");
    expect(roleRow(w, "333333333333", "Viewer").find('[data-testid="role-problem"]').exists()).toBe(false);
  });

  it("selection maps back to new profiles", () => {
    expect(selectionToProfiles({ "111111111111:Billing": "b" })).toEqual([{ name: "b", accountId: "111111111111", roleName: "Billing" }]);
  });
});
