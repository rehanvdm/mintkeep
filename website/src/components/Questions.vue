<script setup lang="ts">
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";

const questions = [
  ["Do I still use the AWS CLI?", "Yes. You need the AWS CLI v2, and your commands stay the same. MintKeep gives the CLI its credentials through credential_process, a standard AWS setting."],
  ["Does MintKeep have to be running?", "Yes, for profiles in the vault. The mintkeep command starts it when it isn't running."],
  ["Do I need Firefox?", "No. MintKeep can use your default browser, but most browsers hold one AWS sign-in at a time. Firefox containers keep accounts side by side."],
  ["Where are my secrets?", "Once you move them to the vault, access keys and SSO sign-ins are in an encrypted file on your computer. Temporary credentials stay in memory. MintKeep never saves your vault password."],
  ["How does MintKeep limit an agent?", "With AWS itself. MintKeep calls GetScopedCredentials in AWS STS with the policy you approved. The agent gets temporary credentials that can do only what that policy allows. The profile's role or IAM user needs the sts:GetScopedCredentials permission."],
  ["Can an agent get around it?", "The hook stops mistakes. A program that runs as you can always try something else. The short-lived, limited credentials are the real protection, because AWS enforces them."],
  ["What if I stop using MintKeep?", "Do this before you remove the app. Open Settings, then General, then Export plain AWS files. MintKeep writes your config and credentials files as the AWS CLI reads them without MintKeep, keys included. Replace your AWS files with them, then delete the exports."],
  ["What does it cost?", "Nothing. MintKeep is free and open source under GPL-3.0."],
  ["Why does Windows show a warning?", "The Windows build is not signed yet, so SmartScreen can warn you the first time. If it does, click More info, then Run anyway. The macOS build is signed and notarised."],
];
</script>

<template>
  <!-- The closed answers stay in the HTML, for agents, search engines and find in page. -->
  <Accordion type="single" collapsible :unmount-on-hide="false" class="border-t">
    <AccordionItem v-for="[q, a] in questions" :key="q" :value="q!">
      <AccordionTrigger class="items-center py-6 text-left text-xl font-semibold tracking-tight sm:text-2xl">{{ q }}</AccordionTrigger>
      <AccordionContent class="max-w-2xl pb-7 text-lg leading-relaxed text-muted-foreground">{{ a }}</AccordionContent>
    </AccordionItem>
  </Accordion>
</template>
