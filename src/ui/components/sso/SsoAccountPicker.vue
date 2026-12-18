<script setup lang="ts">
// Roles that already have a profile for this session are ticked and locked.
import { computed, ref } from "vue";
import { Search } from "lucide-vue-next";
import type { ProfileSummary, SsoAccount, SsoSessionSummary } from "../../../shared/types";
import { suggestProfileName } from "../../../shared/sso";
import { formatAccountId } from "@/lib/utils";
import Checkbox from "../ui/Checkbox.vue";
import Input from "../ui/Input.vue";
import { selectionKey, type Selection } from "./selection";

const props = defineProps<{
  accounts: SsoAccount[];
  profiles: ProfileSummary[];
  session: SsoSessionSummary;
  /** By selection key, from selectionProblems(). */
  problems: Map<string, string>;
}>();
/** Selection key (accountId:roleName) → new profile name. */
const selection = defineModel<Selection>({ required: true });

const query = ref("");

const existing = computed(() => {
  const m = new Map<string, string>();
  for (const p of props.profiles) {
    const sameSession = p.ssoSession === props.session.name || (!p.ssoSession && p.ssoStartUrl === props.session.startUrl);
    if (p.kind === "sso" && sameSession && p.accountId && p.roleName) m.set(selectionKey(p.accountId, p.roleName), p.name);
  }
  return m;
});

interface RoleRow {
  account: SsoAccount;
  role: string;
  key: string;
  existing?: string;
}

const visible = computed(() => {
  const terms = query.value.toLowerCase().split(/\s+/).filter(Boolean);
  return props.accounts
    .map((account) => {
      const accountText = [account.accountName, account.accountId, account.email].join(" ").toLowerCase();
      const rows: RoleRow[] = account.roles
        .filter((role) => {
          const text = `${accountText} ${role.toLowerCase()}`;
          return terms.every((t) => text.includes(t));
        })
        .map((role) => {
          const key = selectionKey(account.accountId, role);
          return { account, role, key, existing: existing.value.get(key) };
        });
      return { account, rows };
    })
    .filter((g) => g.rows.length > 0);
});

const selectable = computed(() => visible.value.flatMap((g) => g.rows).filter((r) => !r.existing));
const allVisibleSelected = computed(() => selectable.value.length > 0 && selectable.value.every((r) => r.key in selection.value));
const count = computed(() => Object.keys(selection.value).length);

function takenNames(except?: string): Set<string> {
  const names = new Set(props.profiles.map((p) => p.name));
  for (const [k, n] of Object.entries(selection.value)) if (k !== except) names.add(n);
  return names;
}

function toggle({ account, role, key }: RoleRow, on: boolean) {
  const next = { ...selection.value };
  if (on) next[key] = suggestProfileName(account.accountName, role, takenNames(key));
  else delete next[key];
  selection.value = next;
}

function toggleAll() {
  const on = !allVisibleSelected.value;
  const next = { ...selection.value };
  const taken = takenNames();
  for (const { account, role, key } of selectable.value) {
    if (!on) delete next[key];
    else if (!(key in next)) taken.add((next[key] = suggestProfileName(account.accountName, role, taken)));
  }
  selection.value = next;
}

function rename(key: string, name: string) {
  selection.value = { ...selection.value, [key]: name.trim() };
}
</script>

<template>
  <div class="space-y-3" data-testid="account-picker">
    <div class="flex items-center gap-3">
      <div class="relative flex-1">
        <Search class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input v-model="query" class="pl-8" placeholder="Filter accounts and roles…" aria-label="Filter accounts" data-testid="account-filter" />
      </div>
      <button
        class="shrink-0 text-[13px] font-medium text-brand hover:underline disabled:text-muted-foreground disabled:no-underline"
        :disabled="selectable.length === 0"
        data-testid="select-all"
        @click="toggleAll"
      >
        {{ allVisibleSelected ? "Clear" : query ? "Select shown" : "Select all" }}
      </button>
    </div>

    <p v-if="accounts.length === 0" class="py-8 text-center text-[13px] text-muted-foreground" data-testid="no-accounts">
      This session has no accounts assigned. Ask your AWS admin to give you access.
    </p>
    <p v-else-if="visible.length === 0" class="py-8 text-center text-[13px] text-muted-foreground">Nothing matches “{{ query }}”.</p>

    <section
      v-for="g in visible"
      :key="g.account.accountId"
      class="overflow-hidden rounded-lg border bg-card"
      data-testid="sso-account"
      :data-account="g.account.accountId"
    >
      <header class="flex items-baseline gap-2 border-b bg-muted/40 px-3 py-1.5">
        <span class="truncate text-[13px] font-medium">{{ g.account.accountName }}</span>
        <span class="selectable font-mono text-xs text-muted-foreground">{{ formatAccountId(g.account.accountId) }}</span>
        <span v-if="g.account.email" class="ml-auto truncate pl-2 text-xs text-muted-foreground">{{ g.account.email }}</span>
      </header>
      <ul class="divide-y">
        <li
          v-for="r in g.rows"
          :key="r.key"
          class="flex min-h-10 items-center gap-3 px-3 py-1.5"
          data-testid="sso-role"
          :data-role="r.role"
        >
          <label class="flex min-w-0 flex-1 items-center gap-2.5">
            <Checkbox
              :model-value="Boolean(r.existing) || r.key in selection"
              :disabled="Boolean(r.existing)"
              :aria-label="`${g.account.accountName} ${r.role}`"
              data-testid="role-checkbox"
              @update:model-value="(v) => toggle(r, v === true)"
            />
            <span class="truncate text-[13px]">{{ r.role }}</span>
          </label>
          <span v-if="r.existing" class="shrink-0 text-xs text-muted-foreground" data-testid="role-existing">
            Added as <span class="font-mono text-foreground/80">{{ r.existing }}</span>
          </span>
          <div v-else-if="r.key in selection" class="w-64 shrink-0">
            <Input
              :model-value="selection[r.key]"
              class="h-7 font-mono text-xs"
              spellcheck="false"
              :aria-label="`Profile name for ${g.account.accountName} ${r.role}`"
              :aria-invalid="problems.has(r.key)"
              data-testid="role-profile-name"
              @update:model-value="(v) => rename(r.key, v)"
            />
            <p v-if="problems.has(r.key)" class="mt-1 text-xs text-destructive" data-testid="role-problem">{{ problems.get(r.key) }}</p>
          </div>
        </li>
      </ul>
    </section>
    <span class="sr-only" aria-live="polite">{{ count }} selected</span>
  </div>
</template>
