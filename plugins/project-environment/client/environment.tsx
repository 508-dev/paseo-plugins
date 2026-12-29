import { InheritedHost } from "./host-defaults";
import { HostNavigation } from "./host-directory";
import { ProposalQueue } from "./proposals";
import { messages } from "./messages";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import {
  useTranslation,
  type PluginWorkspacePanelProps,
  useRpc,
  useWorkspace,
} from "@getpaseo/plugin/client";
import { Modal, ScrollView, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import {
  type AllowedRequest,
  suggestApproval,
  proxyRoute,
  listVariables,
  saveVariable,
  removeVariable,
  type variableInput,
  type EditAccess,
  updateVariable,
} from "../shared/environment";
import { VariableCard } from "./variable-card";
import { Source, VaultDialog } from "./vault";
import { ActionButton } from "./action-button";
import { ApprovalQueue, AccessSettings } from "./access";
import { HostPicker } from "./host-picker";
import { BulkEditor } from "./bulk-editor";
import { ProxyRouteField } from "./proxy-route-field";
import { Field } from "./field";
import { EnvironmentEditor } from "./editor";

type EnvironmentProps = Pick<
  PluginWorkspacePanelProps,
  "host" | "workspaceId" | "navigation" | "theme" | "layout"
>;
export function EnvironmentPanel(props: EnvironmentProps) {
  return <WorkspaceEnvironment key={`${props.host.id}:${props.workspaceId}`} {...props} />;
}
function WorkspaceEnvironment({ theme, layout, host, workspaceId, navigation }: EnvironmentProps) {
  const projectId = useWorkspace(workspaceId, (w) => w.projectId ?? "");
  const [chosenScope, setScope] = useState<"project" | "workspace">("project");
  const scope = projectId === "" ? "workspace" : chosenScope;
  const showProject = useCallback(() => setScope("project"), []);
  const showWorkspace = useCallback(() => setScope("workspace"), []);
  const styles = useMemo(
    () => ({
      screen: { flex: 1, backgroundColor: theme.colors.surface0 },
      content: {
        padding: layout.compact ? 16 : 24,
        gap: 20,
        maxWidth: 900,
        width: "100%" as const,
        alignSelf: "center" as const,
      },
    }),
    [theme, layout.compact],
  );
  return (
    <HostNavigation.Provider value={navigation}>
      <ScrollView
        style={styles.screen}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <ProposalQueue theme={theme} workspaceId={workspaceId} hostId={host.id} />
        <ScopedEnvironment
          key={JSON.stringify([scope, projectId])}
          {...{
            theme,
            host,
            workspaceId,
            navigation,
            projectId,
            scope,
            showProject,
            showWorkspace,
          }}
        />
      </ScrollView>
    </HostNavigation.Provider>
  );
}

type ScopedEnvironmentProps = Pick<
  PluginWorkspacePanelProps,
  "theme" | "host" | "workspaceId" | "navigation"
> & {
  projectId: string | null;
  scope: "project" | "workspace";
  showProject(): void;
  showWorkspace(): void;
};

function ScopedEnvironment({
  theme,
  host,
  workspaceId,
  navigation,
  scope,
  projectId,
  showProject,
  showWorkspace,
}: ScopedEnvironmentProps) {
  const { t } = useTranslation(messages);
  const project = useWorkspace(workspaceId, (workspace) => workspace.projectDisplayName);
  const workspaceName = useWorkspace(workspaceId, (workspace) => workspace.name);
  const isProject = scope === "project";
  const [approval, setApproval] = useState<boolean | undefined>();
  const [useProxy, setUseProxy] = useState(false);
  const [url, setUrl] = useState("");
  const [method, setMethod] = useState<AllowedRequest["method"]>("GET");
  const list = useRpc(listVariables);
  const save = useRpc(saveVariable);
  const remove = useRpc(removeVariable);
  const queryClient = useQueryClient();
  const variables = useQuery({
    queryKey: ["project-environment", host.id, workspaceId, projectId],
    retry: false,
    queryFn: () => list({ workspaceId }),
  });
  const [notice, setNotice] = useState<
    { name: string } | { added: number; updated: number } | null
  >(null);
  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["project-environment-catalogue", host.id] });
    return queryClient.invalidateQueries({ queryKey: ["project-environment", host.id] });
  }, [queryClient, host.id]);
  const [filter, setFilter] = useState("");
  const [vault, useVaultSource] = useState(false);
  const switchSource = useCallback(() => useVaultSource((v) => !v), []);
  const [adding, setAdding] = useState(false);
  const toast = useToast();
  const [bulkPending, setBulkPending] = useState(false);
  const [bulk, setBulk] = useState(false);
  const openBulk = useCallback(() => {
    setNotice(null);
    setBulk(true);
  }, []);
  const closeBulk = useCallback(() => setBulk(false), []);
  const completeBulk = useCallback(
    (added: number, updated: number) => {
      setBulk(false);
      setAdding(false);
      setNotice({ added, updated });
      void invalidate();
    },
    [invalidate],
  );
  const addVariable = useCallback(
    async (variable: z.infer<typeof variableInput>) => {
      setNotice(null);
      await save({ workspaceId, scope, variable });
      await invalidate();
    },
    [save, workspaceId, scope, invalidate],
  );
  const removeExisting = useCallback(
    async (name: string) => {
      setNotice(null);
      await remove({ workspaceId, scope, name });
      setNotice({ name });
      await invalidate();
    },
    [remove, workspaceId, scope, invalidate],
  );
  const [editor, setEditor] = useState(() => new EnvironmentEditor({ save: addVariable }));
  const form = useSyncExternalStore(editor.subscribe, editor.getState);
  const pending = form.status === "pending";
  const openAdd = useCallback(() => {
    setEditor(new EnvironmentEditor({ save: addVariable }));
    setApproval(undefined);
    setUseProxy(false);
    setUrl("");
    setMethod("GET");
    setBulk(false);
    setAdding(true);
  }, [addVariable]);
  const override = useCallback(
    (v: {
      name: string;
      description: string;
      proxyUrl?: string;
      proxyMethod?: AllowedRequest["method"];
    }) => {
      const next = new EnvironmentEditor({ save: addVariable });
      next.set("name", v.name);
      next.set("description", v.description);
      setEditor(next);
      setApproval(true);
      setUseProxy(!!v.proxyUrl);
      setUrl(v.proxyUrl ?? "");
      setMethod(v.proxyMethod ?? "GET");
      setBulk(false);
      setAdding(true);
    },
    [addVariable],
  );
  const closeLink = useCallback(() => {
    useVaultSource(false);
    setAdding(false);
    editor.set("value", "");
  }, [editor]);
  const dismissAdd = useCallback(
    (open: boolean) => {
      if (!open && !pending && !bulkPending) {
        editor.set("value", "");
        setAdding(false);
      }
    },
    [bulkPending, pending, editor],
  );
  const styles = useMemo(
    () => ({
      heading: { gap: 6 },
      toolbar: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        flexWrap: "wrap" as const,
        gap: 8,
      },
      title: { color: theme.colors.foreground, fontSize: 16, fontWeight: "600" as const },
      subtitle: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      detail: { color: theme.colors.foregroundMuted, fontSize: 13 },
      error: { color: theme.colors.statusDanger, fontSize: 13 },
      success: { color: theme.colors.statusSuccess, fontSize: 13 },
      section: { gap: 12 },
      actions: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 },
    }),
    [theme],
  );
  const { refetch } = variables;
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);
  const setName = useCallback((text: string) => editor.set("name", text), [editor]);
  const setDescription = useCallback((text: string) => editor.set("description", text), [editor]);
  const setValue = useCallback((text: string) => editor.set("value", text), [editor]);
  const data = variables.data;
  const savedVariables = isProject ? data?.variables : data?.workspaceVariables;
  const query = filter.trim().toLowerCase();
  const matches = savedVariables?.filter(
    ({ name, description }) =>
      name.toLowerCase().includes(query) || description.toLowerCase().includes(query),
  );
  const transferableNames = useMemo(
    () => savedVariables?.filter((v) => !v.proxyUrl && !v.linked).map((v) => v.name) ?? [],
    [savedVariables],
  );
  const inherited = isProject
    ? []
    : (data?.hostVariables ?? []).filter(
        (v) =>
          !data?.variables.some((p) => p.name === v.name) &&
          !data?.workspaceVariables.some((w) => w.name === v.name) &&
          [v.name, v.description].some((text) => text.toLowerCase().includes(query)),
      );
  const target = useMemo(() => {
    if (!isProject) return { kind: "workspace" as const, workspaceId };
    return data ? { kind: "project" as const, scopeId: data.scopeId } : null;
  }, [data, isProject, workspaceId]);
  const update = useRpc(updateVariable);
  const saveExisting = useCallback(
    async (variable: z.infer<typeof variableInput>, access?: EditAccess) => {
      if (!target) throw new Error("Variable scope unavailable");
      setNotice(null);
      await update({ target, variable, access });
      await invalidate();
    },
    [target, update, invalidate],
  );
  const askFirst = approval ?? suggestApproval(form.name);
  const submit = useCallback(async () => {
    const existingNames = savedVariables?.map((variable) => variable.name) ?? [];
    await editor.save(existingNames, useProxy ? url : undefined, method, askFirst);
    const result = editor.getState();
    if (result.status === "saved" && typeof result.message === "object") {
      setAdding(false);
      toast.show(t("added", { name: result.message.name }), { variant: "success" });
    }
  }, [editor, savedVariables, useProxy, url, method, toast, t, askFirst]);
  let messageStyle = styles.detail;
  if (form.status === "error") messageStyle = styles.error;
  if (form.status === "saved") messageStyle = styles.success;
  return (
    <>
      <View style={styles.heading}>
        <View style={styles.toolbar}>
          <View>
            <Text style={styles.title}>{t("environment")}</Text>
            <HostPicker
              {...{ host, theme, workspaceId, navigation, target }}
              names={transferableNames}
            />
          </View>
          <ActionButton
            label={t("addVariable")}
            onPress={openAdd}
            theme={theme}
            variant="primary"
          />
        </View>
        {projectId !== "" && (
          <View style={styles.actions}>
            <ActionButton
              label={t("projectDefaults")}
              theme={theme}
              onPress={showProject}
              variant={isProject ? "primary" : "outline"}
              selected={isProject}
            />
            <ActionButton
              label={t("workspaceVariables")}
              theme={theme}
              onPress={showWorkspace}
              variant={isProject ? "outline" : "primary"}
              selected={!isProject}
            />
          </View>
        )}
        <Text style={styles.detail}>
          {projectId === ""
            ? t("workspaceOnly", { workspace: workspaceName ?? t("thisWorkspace") })
            : isProject
              ? t("projectScope", { project: project ?? t("thisProject") })
              : t("workspaceScope", { workspace: workspaceName ?? t("thisWorkspace") })}
        </Text>
      </View>
      <ApprovalQueue theme={theme} workspaceId={workspaceId} hostId={host.id} />
      {adding && vault && target ? (
        <VaultDialog
          theme={theme}
          hostId={host.id}
          target={target}
          close={closeLink}
          local={switchSource}
          workspaceId={workspaceId}
          scopeId={projectId ? data?.scopeId : undefined}
        />
      ) : (
        adding && (
          <Modal open title={t(bulk ? "pasteVariables" : "addVariable")} onOpenChange={dismissAdd}>
            <Modal.Content>
              {!bulk && target && !pending && (
                <Source theme={theme} vault={false} choose={switchSource} />
              )}{" "}
              {bulk ? (
                <BulkEditor
                  pending={bulkPending}
                  setPending={setBulkPending}
                  workspaceId={workspaceId}
                  scope={scope}
                  theme={theme}
                  savedVariables={savedVariables}
                  onSaved={completeBulk}
                  refreshSaved={invalidate}
                  onCancel={closeBulk}
                />
              ) : (
                <>
                  <Field
                    label={t("variableName")}
                    value={form.name}
                    placeholder="STRIPE_API_KEY"
                    onChangeText={setName}
                    theme={theme}
                    disabled={pending}
                  />
                  <Field
                    label={t("description")}
                    value={form.description}
                    placeholder={t("purpose")}
                    onChangeText={setDescription}
                    theme={theme}
                    disabled={pending}
                  />
                  <Field
                    label={t("value")}
                    value={form.value}
                    secure
                    onChangeText={setValue}
                    theme={theme}
                    disabled={pending}
                  />
                  <SettingsSwitch
                    label="Protected"
                    hint="Agents can use this credential only for the requests you allow."
                    value={useProxy}
                    onValueChange={setUseProxy}
                    disabled={pending}
                  />
                  {!useProxy && (
                    <SettingsSwitch
                      label="Ask first"
                      hint="Review commands before they receive this value."
                      value={askFirst}
                      onValueChange={setApproval}
                      disabled={pending}
                    />
                  )}
                  {useProxy && (
                    <ProxyRouteField
                      method={method}
                      setMethod={setMethod}
                      theme={theme}
                      value={url}
                      onChangeText={setUrl}
                      disabled={pending}
                    />
                  )}
                  <View style={styles.actions}>
                    <ActionButton
                      label={pending ? t("adding") : t("addVariable")}
                      onPress={submit}
                      theme={theme}
                      variant="primary"
                      disabled={
                        pending ||
                        !variables.isSuccess ||
                        (useProxy && !proxyRoute.safeParse(url).success)
                      }
                    />
                    <ActionButton
                      label={t("pasteVariables")}
                      onPress={openBulk}
                      theme={theme}
                      disabled={pending || !variables.isSuccess}
                    />
                  </View>
                  {variables.isError && (
                    <View style={styles.actions}>
                      <Text style={styles.error}>
                        {t("loadError")} {t("storageHint")}
                      </Text>
                      <ActionButton label={t("retry")} onPress={retry} theme={theme} />
                    </View>
                  )}
                  {form.message ? (
                    <Text accessibilityRole="alert" style={messageStyle}>
                      {typeof form.message === "string"
                        ? t(form.message)
                        : t("added", { name: form.message.name })}
                    </Text>
                  ) : null}
                </>
              )}
            </Modal.Content>
          </Modal>
        )
      )}
      <View style={styles.section}>
        <View style={styles.toolbar}>
          <Text style={styles.subtitle}>{t("savedVariables")}</Text>
          {savedVariables && data && (
            <AccessSettings
              {...{ theme, workspaceId, scope }}
              allowedDefaults={data.allowedDefaults}
              variables={savedVariables}
              refresh={invalidate}
            />
          )}
        </View>
        <Field
          label={t("searchVariables")}
          placeholder={t("nameOrDescription")}
          value={filter}
          onChangeText={setFilter}
          theme={theme}
        />

        {notice ? (
          <Text accessibilityRole="alert" style={styles.success}>
            {"name" in notice ? t("removed", { name: notice.name }) : t("bulkSaved", notice)}
          </Text>
        ) : null}
        {variables.isPending ? <Text style={styles.detail}>{t("loading")}</Text> : null}
        {variables.isError ? (
          <>
            <Text style={styles.error}>
              {t("loadError")} {t("storageHint")}
            </Text>
            <ActionButton label={t("retry")} onPress={retry} theme={theme} />
          </>
        ) : null}
        {savedVariables?.length === 0 && !inherited.length ? (
          <Text style={styles.detail}>{t("noVariables")}</Text>
        ) : null}
        {savedVariables?.length && matches?.length === 0 && !inherited.length ? (
          <Text style={styles.detail}>{t("noSearchResults")}</Text>
        ) : null}
        {target &&
          matches?.map((variable) => (
            <VariableCard
              key={JSON.stringify([target, variable.name, variable.proxyUrl, variable.linked])}
              askFirst={variable.askFirst}
              linked={variable.linked}
              requests={variable.requests}
              proxyUrl={variable.proxyUrl}
              proxyMethod={variable.proxyMethod}
              target={target}
              hostId={host.id}
              name={variable.name}
              description={variable.description}
              theme={theme}
              save={saveExisting}
              remove={removeExisting}
            />
          ))}
        {inherited.map((variable) => (
          <InheritedHost
            key={variable.name}
            {...{ variable, theme, workspaceId, override }}
            hostId={host.id}
            disabled={!!data?.disabledHost?.includes(variable.name)}
            allowed={!!data?.allowedDefaults.includes(variable.name)}
          />
        ))}
      </View>
      <Text style={styles.detail}>{t("environmentPrivacy")}</Text>
    </>
  );
}
