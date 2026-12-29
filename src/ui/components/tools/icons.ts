import type { Component } from "vue";
import { Container, GitBranch, KeyRound } from "lucide-vue-next";
import type { ServiceId } from "../../../shared/tools";

export const SERVICE_ICON: Record<ServiceId, Component> = { github: GitBranch, doppler: KeyRound, depot: Container };
