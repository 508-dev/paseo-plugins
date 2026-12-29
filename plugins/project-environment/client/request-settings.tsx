import { notificationCheck, type Delivery } from "../shared/notifications";
import { useCallback, useMemo, useState, useEffect } from "react";
import { useRpc, useSettings, useTranslation } from "@getpaseo/plugin/client";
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
    <>
      {" "}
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
      <NotificationSettings />
    </>
  );
}

function NotificationSettings() {
  const { t } = useTranslation(messages);
  const check = useRpc(notificationCheck);
  const [state, set] = useState<{ status: Delivery | null; test: boolean }>();
  const [busy, wait] = useState(false);
  useEffect(() => {
    let active = true;
    void check({ test: false }).then(
      ({ status }) => {
        if (active) set({ status, test: false });
        return status;
      },
      () => {
        if (active) set({ status: "failed", test: false });
      },
    );
    return () => {
      active = false;
    };
  }, [check]);
  const test = useCallback(async () => {
    wait(true);
    try {
      set({ ...(await check({ test: true })), test: true });
    } catch {
      set({ status: "failed", test: true });
    } finally {
      wait(false);
    }
  }, [check]);
  return (
    <SettingsSection title={t("requestNotifications")}>
      <SettingsCard>
        <SettingsAction
          label={t(state?.test ? "testResult" : "lastRequestNotice")}
          actionLabel={t("testNotice")}
          onPress={test}
          disabled={busy || !state || state.status === "unsupported"}
        />
        <SettingsRow
          label={
            busy || !state
              ? t("loading")
              : state.status
                ? t(`delivery_${state.status}`)
                : t("noNotices")
          }
        />
      </SettingsCard>
    </SettingsSection>
  );
}
