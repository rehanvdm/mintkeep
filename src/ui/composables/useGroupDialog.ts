import { ref, type Ref } from "vue";
import type { AccountGroup } from "../../shared/types";
import type { ListedGroup } from "../../shared/profileListing";
import type { GroupAction } from "../components/ProfileList.vue";
import type { AppStore } from "./useAppState";

/** Folds and moves go straight to the store, the rest open the group dialog. */
export function useGroupDialog(store: AppStore, groups: Ref<AccountGroup[]>) {
  const open = ref(false);
  const mode = ref<"create" | "rename" | "delete">("rename");
  const target = ref<AccountGroup>();
  /** Accounts in the target group. */
  const count = ref(0);
  /** What to do with the group that "create" makes. */
  let then: ((g: AccountGroup) => void) | undefined;

  function show(m: typeof mode.value, group?: AccountGroup, accounts = 0, after?: (g: AccountGroup) => void) {
    then = after;
    target.value = group;
    count.value = accounts;
    mode.value = m;
    open.value = true;
  }

  function act(action: GroupAction, g: ListedGroup) {
    if (!g.id && action === "toggle") return void store.setCollapsed({ ungrouped: !g.collapsed });
    const group = groups.value.find((x) => x.id === g.id);
    if (!group) return;
    if (action === "toggle") void store.setCollapsed({ groups: { [group.id]: !group.collapsed } });
    else if (action === "up" || action === "down") void store.moveGroup(group.id, action === "up" ? -1 : 1);
    else show(action, group, g.accounts.length);
  }

  return {
    open,
    mode,
    target,
    count,
    create: (after?: (g: AccountGroup) => void) => show("create", undefined, 0, after),
    created: (g: AccountGroup) => then?.(g),
    act,
  };
}
