import { useCallback, useMemo } from "react";
import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import {
  SettingsSection,
  SettingsCard,
  SettingsAction,
  SettingsSelect,
  SettingsRow,
} from "@getpaseo/plugin/client/ui";
import { requestSettings, reviewMinutes } from "../shared/expiry";
import { messages } from "./messages";

export function RequestSettings() {
  const { t } = useTranslation(messages);
  const settings = useSettings(requestSettings);
  const options = useMemo(
    () => reviewMinutes.map((value) => ({ value, label: t("reviewMinutes", { minutes: value }) })),
    [t],
  );
  const save = useCallback(
    (minutes: (typeof reviewMinutes)[number]) => {
      if (settings.status === "ready" && !settings.saving)
        void settings.save({ minutes }, settings.revision);
    },
    [settings],
  );
  return (
    <SettingsSection title={t("requestExpiry")}>
      <SettingsCard>
        {settings.status === "ready" ? (
          <SettingsSelect
            label={t("reviewWindow")}
            options={options}
            value={settings.values.minutes}
            onValueChange={save}
            disabled={settings.saving}
            error={settings.saveError}
          />
        ) : settings.status === "loading" ? (
          <SettingsRow label={t("loading")} />
        ) : (
          <SettingsAction
            label={settings.error}
            actionLabel={t("retry")}
            onPress={settings.reload}
          />
        )}
        {settings.status === "invalid" && (
          <SettingsAction
            label={t("requestExpiry")}
            actionLabel={t("resetExpiry")}
            onPress={settings.reset}
            disabled={settings.saving}
          />
        )}
        <SettingsRow label={t("expiryHint")} />
      </SettingsCard>
    </SettingsSection>
  );
}
