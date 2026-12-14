import type { SessionListItem } from "../domain/sessionFilters";
import { locale, t } from "../i18n/locale";

export const recoveryLabels: Record<NonNullable<SessionListItem["recovery"]>, string> = {
  get reconnecting() { return t("再接続中", "Reconnecting"); },
  get stale() { return t("接続の復旧待ち", "Waiting to reconnect"); },
  get syncing() { return t("状態を確認中", "Checking status"); },
};

export function sessionRecoveryText(state: string, recovery: SessionListItem["recovery"]): string {
  if (recovery === "reconnecting") {
    return locale() === "en" ? `${state} · ${recoveryLabels.reconnecting}` : `${state}・${recoveryLabels.reconnecting}`;
  }
  if (recovery === "stale") {
    return locale() === "en" ? `Last seen: ${state}` : `最終確認時は${state}`;
  }
  if (recovery === "syncing") return recoveryLabels.syncing;
  return state;
}
