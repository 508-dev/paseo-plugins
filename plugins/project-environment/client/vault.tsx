import { useCallback, useState, useEffect, useMemo } from "react";
import { View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { reference, vaultChange } from "../shared/vault";
import { variableName, proxyRoute, type VariableTarget } from "../shared/environment";
import { messages } from "./messages";
import { Field } from "./field";
import { ActionButton } from "./action-button";
import { Note, Picker, row, stack } from "./connections";

type Context = { theme: PluginTheme; hostId: string; target: VariableTarget };
type Review = z.infer<typeof vaultChange.output>;
export function Source({
  theme,
  vault,
  choose,
}: {
  theme: PluginTheme;
  vault: boolean;
  choose(): void;
}) {
  return (
    <View style={row}>
      <ActionButton
        theme={theme}
        label="Local value"
        variant={vault ? "outline" : "primary"}
        onPress={choose}
        disabled={!vault}
      />
      <ActionButton
        theme={theme}
        label="1Password"
        variant={vault ? "primary" : "outline"}
        onPress={choose}
        disabled={vault}
      />
    </View>
  );
}
export function VaultDialog({
  theme,
  hostId,
  target,
  close,
  local,
  existing,
  linked,
  description = "",
  askFirst = true,
  protectedValue,
  workspaceId,
  scopeId,
}: Context & {
  close(): void;
  local?(): void;
  existing?: string;
  linked?: boolean;
  description?: string;
  askFirst?: boolean;
  protectedValue?: boolean;
  workspaceId?: string;
  scopeId?: string;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const cache = useQueryClient();
  const rpc = useRpc(vaultChange);
  const [mode, setMode] = useState<"link" | "edit" | "repair" | "move" | "update">(
    linked ? "edit" : existing ? "move" : "link",
  );
  const [name, rename] = useState(existing ?? "");
  const [note, setNote] = useState(description);
  const [connection, setConnection] = useState("");
  const [manual, setManual] = useState(false);
  const [ref, setRef] = useState("");
  const [review, show] = useState<Review>();
  const [info, inspect] = useState<Review>();
  const [access, allow] = useState(askFirst ? "Ask first" : "Automatic");
  const [url, route] = useState("");
  const [value, replace] = useState("");
  const [scope, assign] = useState(target);
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const move = mode === "move",
    edit = mode === "edit",
    repair = mode === "repair",
    update = mode === "update",
    add = mode === "link";
  const dismiss = useCallback(
    (open: boolean) => {
      if (!open && !busy) close();
    },
    [close, busy],
  );
  const editName = useCallback((v: string) => {
    rename(v);
    fail((e) => (e === "conflict" ? "" : e));
  }, []);
  const repairLink = useCallback(() => setMode("repair"), []);
  const choose = useCallback(
    (id: string, path: string, alias: string) => {
      setManual(!alias);
      setConnection(id);
      setRef(path);
      if (!existing && alias) rename(alias);
      fail((e) => (e === "uncertain" ? e : ""));
    },
    [existing],
  );
  const policy = useMemo(
    () =>
      ["Ask first", "Automatic", ...(add ? ["Protected"] : [])].map((label) => ({
        label,
        pick: () => allow(label),
      })),
    [add],
  );
  const scopes = useMemo(
    () =>
      [
        ...(scopeId ? [{ kind: "project" as const, scopeId }] : []),
        ...(workspaceId ? [{ kind: "workspace" as const, workspaceId }] : []),
        { kind: "host" as const },
      ].map((s) => ({ kind: s.kind, pick: () => assign(s) })),
    [scopeId, workspaceId],
  );
  useEffect(() => {
    if (!existing || !linked) return;
    let current = true;
    void rpc({ action: "inspect", name: existing, target }).then(
      (v) => {
        if (current) inspect(v);
        return;
      },
      () => {
        if (current) inspect({ status: "failed" });
      },
    );
    return () => {
      current = false;
    };
  }, [rpc, target, existing, linked]);
  const prepare = useCallback(async () => {
    if (!existing) return;
    wait(true);
    try {
      const v = await rpc({ action: "reviewUpdate", name: existing, target });
      if (!v.revision) throw new Error();
      show(v);
      setMode("update");
    } catch {
      fail("Could not verify this field.");
    } finally {
      wait(false);
    }
  }, [existing, rpc, target]);
  const valid =
    variableName.safeParse(name).success &&
    note.length <= 500 &&
    (update
      ? !!value
      : edit
        ? name !== existing || description !== note || askFirst !== (access === "Ask first")
        : !!connection &&
          !!ref &&
          (move || reference.safeParse(ref).success) &&
          (access !== "Protected" || proxyRoute.safeParse(url).success));
  const save = useCallback(async () => {
    if (busy || !valid) return;
    wait(true);
    fail("");
    const base = { target: scope, name: existing ?? name };
    const revision = review?.revision;
    try {
      const result = await rpc(
        edit
          ? {
              ...base,
              action: "edit",
              alias: name,
              previous: askFirst,
              askFirst: access === "Ask first",
              description: note,
            }
          : update
            ? { ...base, action: "update", revision: revision!, value }
            : move
              ? revision
                ? { ...base, action: "move", vault: ref, connection, revision }
                : { ...base, action: "review", vault: ref, connection }
              : repair
                ? revision
                  ? {
                      ...base,
                      action: "repair",
                      reference: review!.reference!,
                      connection,
                      revision,
                    }
                  : { ...base, action: "preview", manual, reference: ref, connection }
                : {
                    ...base,
                    action: "link",
                    manual,
                    reference: ref,
                    connection,
                    description: note,
                    askFirst: access === "Ask first",
                    proxyUrl: access === "Protected" ? url : undefined,
                  },
      );
      if (result.status === "review") {
        show(result);
        return;
      }
      if (result.status !== "saved") {
        if (result.status === "conflict" && revision) {
          show(undefined);
          setConnection("");
          setRef("");
          if (update) {
            replace("");
            setMode("edit");
          }
        }
        fail(result.status);
        return;
      }
      for (const k of ["project-environment", "project-environment-catalogue"])
        void cache.invalidateQueries({ queryKey: [k, hostId] });
      toast.show(t("vaultSaved", { name }), { variant: "success" });
      close();
    } catch {
      fail(revision ? "uncertain" : "failed");
    } finally {
      wait(false);
    }
  }, [
    valid,
    busy,
    existing,
    scope,
    name,
    review,
    rpc,
    edit,
    askFirst,
    access,
    note,
    update,
    value,
    move,
    connection,
    manual,
    ref,
    repair,
    url,
    hostId,
    cache,
    toast,
    t,
    close,
  ]);
  const labels = {
    host: "All workspaces on this host",
    workspace: "This workspace",
    project: "Project defaults",
  };
  return (
    <Modal
      open
      title={existing ? "1Password · " + existing : t("addVariable")}
      onOpenChange={dismiss}
    >
      <Modal.Content>
        <View style={stack}>
          {local && !busy && <Source theme={theme} vault choose={local} />}
          {!add && (
            <Note theme={theme} title>
              {labels[scope.kind]}
            </Note>
          )}
          {edit && (
            <>
              <Note theme={theme}>
                {!info
                  ? "Checking link…"
                  : (info.label ?? "Link unavailable. Repair this link or reconnect in Settings.")}
              </Note>
              <View style={row}>
                <ActionButton
                  theme={theme}
                  label="Repair link"
                  onPress={repairLink}
                  disabled={busy}
                />
                {info?.writable && (
                  <ActionButton
                    theme={theme}
                    label="Update 1Password field"
                    onPress={prepare}
                    disabled={busy}
                  />
                )}
              </View>
            </>
          )}
          {(repair || move || add) && !review && (
            <Picker theme={theme} move={move} onChoose={choose} />
          )}
          {(edit || (add && ref)) && (
            <>
              <Field
                label={t("variableName")}
                theme={theme}
                value={name}
                onChangeText={editName}
                disabled={busy}
              />
              <Field
                label={t("description")}
                theme={theme}
                value={note}
                onChangeText={setNote}
                disabled={busy}
              />
              {add && (
                <>
                  <Note theme={theme} title>
                    Available to
                  </Note>
                  <View style={row}>
                    {scopes.map((s) => (
                      <ActionButton
                        key={s.kind}
                        theme={theme}
                        label={labels[s.kind]}
                        variant={scope.kind === s.kind ? "primary" : "outline"}
                        onPress={s.pick}
                        disabled={busy}
                      />
                    ))}
                  </View>
                </>
              )}
              {!protectedValue && (
                <>
                  <Note theme={theme} title>
                    Agent access
                  </Note>
                  <View style={row}>
                    {policy.map((p) => (
                      <ActionButton
                        key={p.label}
                        theme={theme}
                        label={p.label}
                        variant={access === p.label ? "primary" : "outline"}
                        onPress={p.pick}
                        disabled={busy}
                      />
                    ))}
                  </View>
                </>
              )}
              {access === "Protected" && (
                <Field
                  theme={theme}
                  label="Allowed HTTPS GET endpoint"
                  value={url}
                  onChangeText={route}
                  disabled={busy}
                />
              )}
              {access === "Automatic" && !protectedValue && (
                <Note theme={theme}>
                  {t(scope.kind === "workspace" ? "automaticLocal" : "automaticWarning")}
                </Note>
              )}
            </>
          )}
          {review && move && (
            <Note theme={theme}>
              {t("vaultConfirm", { name, vault: review.destination?.name ?? "" })}
            </Note>
          )}
          {review && repair && (
            <Note theme={theme}>
              Relink {name} in {labels[scope.kind]} to {review.label}? Other links stay unchanged. A
              new identity resets approvals.
            </Note>
          )}
          {update && review && (
            <>
              <Impact theme={theme} review={review} />
              <Field
                label="New value"
                secure
                value={value}
                onChangeText={replace}
                theme={theme}
                disabled={busy}
              />
            </>
          )}
          {!!error && (
            <Note theme={theme}>
              {error === "uncertain"
                ? t("vault_uncertain")
                : error === "conflict"
                  ? "Name in use or review expired. Check the target and try again."
                  : "Check connection access and select one unique field."}
            </Note>
          )}
          <View style={row}>
            <ActionButton theme={theme} label={t("cancel")} onPress={close} disabled={busy} />
            <ActionButton
              theme={theme}
              variant="primary"
              label={
                busy
                  ? t("saving")
                  : edit
                    ? t("saveValue")
                    : update
                      ? "Update 1Password"
                      : add
                        ? t("vaultLink")
                        : !review
                          ? "Review"
                          : repair
                            ? "Confirm repair"
                            : t("vaultMove")
              }
              onPress={save}
              disabled={busy || !valid || error === "uncertain"}
            />
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}
export function Impact({ theme, review }: { theme: PluginTheme; review: Review }) {
  return (
    <View style={stack}>
      <Note theme={theme} title>
        {review.label}
      </Note>
      {review.affected?.map((line) => (
        <Note key={line} theme={theme}>
          {line}
        </Note>
      ))}
      <Note theme={theme}>This replaces the field for every consumer, including other hosts.</Note>
    </View>
  );
}
