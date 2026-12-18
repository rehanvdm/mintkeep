<script setup lang="ts">
// A session outside the vault can only move in: its profiles don't work in MintKeep until then, so Sign in waits.
// Old-format SSO profiles get a row per portal too. Rows only: Settings wraps them in a card.
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuRoot, DropdownMenuTrigger } from "reka-ui";
import { Check, Ellipsis, KeyRound, LoaderCircle, LogIn, Pencil } from "lucide-vue-next";
import type { LegacySsoSummary, SsoSessionSummary } from "../../../shared/types";
import { loginKey } from "../../../shared/sso";
import { cn, shortUrl, ssoLoginLabel } from "@/lib/utils";
import Button from "../ui/Button.vue";
import { menuClass, menuItemClass } from "../ui/menu";

const props = defineProps<{ sessions: SsoSessionSummary[]; legacy: LegacySsoSummary[]; signingIn: Set<string> }>();
const emit = defineEmits<{
  signIn: [name: string];
  cancel: [name: string];
  edit: [name: string];
  moveToVault: [name: string];
  writeCache: [name: string, on: boolean];
  legacySignIn: [group: LegacySsoSummary];
  legacyMove: [group: LegacySsoSummary];
  legacyCancel: [profile: string];
}>();

const waiting = (s: SsoSessionSummary) => props.signingIn.has(loginKey({ session: s.name }));
const legacyWaiting = (g: LegacySsoSummary) => g.profiles.find((profile) => props.signingIn.has(loginKey({ profile })));
const host = (url: string) => shortUrl(url).replace(/\/.*$/, "");
const signedIn = (s: SsoSessionSummary) => s.login.status === "signed-in";
</script>

<template>
  <ul class="divide-y" data-testid="sso-sessions">
    <li v-for="s in sessions" :key="s.name" class="flex items-center gap-3 px-4 py-3" data-testid="sso-session" :data-session="s.name">
      <span :class="['size-2 shrink-0 rounded-full', signedIn(s) ? 'bg-emerald-500' : 'bg-muted-foreground/40']" aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <p class="flex min-w-0 items-center gap-2">
          <span class="truncate font-medium" :title="shortUrl(s.startUrl)" data-testid="sso-session-name">{{ s.name }}</span>
          <span
            v-if="s.vault"
            class="flex shrink-0 items-center gap-1 rounded border px-1.5 text-[11px] text-muted-foreground"
            title="MintKeep keeps the sign-in encrypted in the vault"
            data-testid="sso-session-vault"
            ><KeyRound class="size-3" /> vault</span
          >
        </p>
        <p class="mt-0.5 truncate text-[13px] text-muted-foreground" data-testid="sso-session-status">
          <template v-if="waiting(s)">Waiting for you to sign in in the browser…</template>
          <template v-else>{{ ssoLoginLabel(s.login) }}</template>
          · {{ s.region ?? "no region" }} · {{ s.profileCount }} {{ s.profileCount === 1 ? "profile" : "profiles" }}
        </p>
      </div>
      <Button v-if="!s.vault" variant="outline" size="sm" data-testid="session-move-vault" @click="emit('moveToVault', s.name)">
        <KeyRound class="size-3.5" /> Move to vault
      </Button>
      <template v-else-if="waiting(s)">
        <LoaderCircle class="size-4 animate-spin text-muted-foreground" />
        <Button variant="outline" size="sm" data-testid="session-cancel" @click="emit('cancel', s.name)">Cancel</Button>
      </template>
      <Button v-else-if="!signedIn(s)" variant="outline" size="sm" data-testid="session-sign-in" @click="emit('signIn', s.name)">
        <LogIn class="size-3.5" /> Sign in
      </Button>
      <DropdownMenuRoot :modal="false">
        <DropdownMenuTrigger as-child>
          <Button variant="ghost" size="icon" class="size-7 text-muted-foreground" :aria-label="`More for ${s.name}`" data-testid="session-menu">
            <Ellipsis class="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent
            align="end"
            :side-offset="4"
            :class="cn(menuClass, 'min-w-44')"
            data-testid="session-menu-content"
          >
            <DropdownMenuItem :class="menuItemClass" data-testid="session-edit" @select="emit('edit', s.name)">
              <Pencil class="size-3.5 text-muted-foreground" /> Edit session…
            </DropdownMenuItem>
            <DropdownMenuItem
              v-if="s.vault"
              :class="menuItemClass"
              title="Also write the access token to the AWS CLI's SSO cache, for tools that read it. The refresh token stays in the vault."
              data-testid="session-write-cache"
              :data-on="s.writeCache ? 'true' : undefined"
              @select="emit('writeCache', s.name, !s.writeCache)"
            >
              <Check :class="['size-3.5', s.writeCache ? '' : 'invisible']" /> Write the SSO cache
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenuRoot>
    </li>
    <li
      v-for="g in legacy"
      :key="`${g.startUrl} ${g.region}`"
      class="flex items-center gap-3 px-4 py-3"
      data-testid="sso-legacy"
      :data-start-url="g.startUrl"
    >
      <span :class="['size-2 shrink-0 rounded-full', g.login.status === 'signed-in' ? 'bg-emerald-500' : 'bg-muted-foreground/40']" aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <p class="flex min-w-0 items-center gap-2">
          <span class="truncate font-medium" :title="shortUrl(g.startUrl)">{{ host(g.startUrl) }}</span>
          <span class="shrink-0 rounded border px-1.5 text-[11px] text-muted-foreground">old format</span>
        </p>
        <p class="mt-0.5 truncate text-[13px] text-muted-foreground" data-testid="sso-legacy-status">
          <template v-if="legacyWaiting(g)">Waiting for you to sign in in the browser…</template>
          <template v-else>{{ ssoLoginLabel(g.login) }}</template>
          · {{ g.region ?? "no region" }} · {{ g.profiles.length }} {{ g.profiles.length === 1 ? "profile" : "profiles" }}
        </p>
      </div>
      <Button v-if="g.upgrade" variant="outline" size="sm" data-testid="legacy-move-vault" @click="emit('legacyMove', g)">
        <KeyRound class="size-3.5" /> Move to vault
      </Button>
      <!-- No region: it can't switch to an [sso-session], so it can't move. The AWS CLI keeps signing it in. -->
      <template v-else-if="legacyWaiting(g)">
        <LoaderCircle class="size-4 animate-spin text-muted-foreground" />
        <Button variant="outline" size="sm" data-testid="legacy-cancel" @click="emit('legacyCancel', legacyWaiting(g)!)">Cancel</Button>
      </template>
      <Button v-else-if="g.login.status !== 'signed-in'" variant="outline" size="sm" data-testid="legacy-sign-in" @click="emit('legacySignIn', g)">
        <LogIn class="size-3.5" /> Sign in
      </Button>
      <!-- Keeps the buttons in line with rows that have ⋯. -->
      <span class="size-7 shrink-0" aria-hidden="true" />
    </li>
  </ul>
</template>
