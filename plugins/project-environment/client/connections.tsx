import { useCallback, useEffect, useState, useMemo } from "react";
import { Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import type { z } from "zod";
import {
  discoverAccounts,
  vaultName,
  accountName,
  identifier,
  describeLink,
  connections,
  linkedSecrets,
  type ConnectionInfo,
  type Option,
} from "../shared/vault";
import { ActionButton } from "./action-button";
import { Field } from "./field";

export const stack = { gap: 10 };
export const row = { gap: 6, flexDirection: "row" as const, flexWrap: "wrap" as const };
export function Note({
  theme,
  children,
  title = false,
}: {
  theme: PluginTheme;
  children: React.ReactNode;
  title?: boolean;
}) {
  const style = useMemo(
    () => ({
      fontSize: title ? 15 : 13,
      fontWeight: title ? ("600" as const) : ("400" as const),
      color: title ? theme.colors.foreground : theme.colors.foregroundMuted,
    }),
    [theme, title],
  );
  return <Text style={style}>{children}</Text>;
}
type Props = { theme: PluginTheme };
type Result = z.infer<typeof connections.output>;
export function ConnectionSettings({ theme }: Props) {
  const rpc = useRpc(connections);
  const list = useRpc(linkedSecrets);
  const [result, set] = useState<Result>();
  const [links, show] = useState<z.infer<typeof linkedSecrets.output>["links"]>();
  const [draft, edit] = useState<Partial<ConnectionInfo>>();
  const [token, type] = useState("");
  const [message, tell] = useState("");
  const [busy, wait] = useState(false);
  const run = useCallback(
    async (input: z.infer<typeof connections.input>) => {
      wait(true);
      tell("");
      try {
        const info = await rpc(input);
        set(info);
        edit(undefined);
        type("");
        if (input.action === "connect" || input.action === "browse")
          tell(
            "Connected · " + (info.options.map((v) => v.name).join(", ") || "No accessible vaults"),
          );
      } catch {
        tell("Connection unavailable. Check account access and reconnect.");
      } finally {
        wait(false);
      }
    },
    [rpc],
  );
  const toggle = useCallback(() => {
    if (result) {
      set(undefined);
      show(undefined);
      edit(undefined);
      type("");
      tell("");
    } else void run({ action: "list" });
  }, [result, run]);
  const toggleLinks = useCallback(async () => {
    if (links) return show(undefined);
    try {
      show((await list({})).links);
    } catch {
      tell("Could not load linked secrets.");
    }
  }, [links, list]);
  const discover = useRpc(discoverAccounts);
  const [accounts, found] = useState<z.infer<typeof discoverAccounts.output>["accounts"]>([]);
  const [custom, customize] = useState(false);
  const rename = useCallback(() => customize(true), []);
  const manual = useCallback(() => {
    found([]);
    edit((d) => ({ ...d, account: "" }));
    tell("");
  }, []);
  const find = useCallback(async () => {
    wait(true);
    tell("");
    try {
      const response = await discover({});
      found(response.accounts);
      if (response.accounts.length)
        edit((d) => ({
          ...d,
          account: response.accounts.length === 1 ? response.accounts[0].id : "",
        }));
      if (!response.accounts.length)
        tell("No accounts found. Enter the account name from the 1Password sidebar.");
    } catch {
      tell("Couldn’t list accounts with the 1Password CLI. Enter your account name manually.");
    } finally {
      wait(false);
    }
  }, [discover]);
  const suggestions = useMemo(
    () =>
      accounts.map((a) => ({
        ...a,
        pick: () => {
          edit((d) => ({ ...d, account: a.id }));
          tell("");
        },
      })),
    [accounts],
  );
  const selected = accounts.find((a) => a.id === draft?.account);
  const proposed =
    selected?.domain ?? (draft?.mode === "desktop" ? draft.account?.trim() : undefined);
  const base = proposed && vaultName.safeParse(proposed).success ? proposed : "1Password";
  const used = new Set(result?.connections.filter((c) => c.id !== draft?.id).map((c) => c.name));
  let suggested = base;
  for (let i = 2; used.has(suggested); i++) suggested = base.slice(0, 250) + " " + i;
  const label = draft?.name?.trim() || suggested;
  const validLabel =
    vaultName.safeParse(label).success &&
    !result?.connections.some((c) => c.id !== draft?.id && c.name === label);
  const validAccount = (draft?.mode === "desktop" ? accountName : identifier).safeParse(
    draft?.account?.trim(),
  ).success;
  const start = useCallback(() => {
    found([]);
    customize(false);
    edit({ mode: "desktop", permission: "read" });
    type("");
    tell("");
  }, []);
  const cancel = useCallback(() => {
    edit(undefined);
    type("");
  }, []);
  const name = useCallback((v: string) => edit((d) => ({ ...d, name: v })), []);
  const account = useCallback((v: string) => edit((d) => ({ ...d, account: v })), []);
  const connect = useCallback(() => {
    if (validLabel && validAccount && draft?.account && draft.mode)
      void run({
        action: "connect",
        id: draft.id,
        name: label,
        account: draft.account.trim(),
        mode: draft.mode,
        permission: result?.writes && draft.mode !== "cli" ? (draft.permission ?? "read") : "read",
        token: draft.mode === "service" ? token : undefined,
      });
  }, [draft, token, run, result?.writes, label, validLabel, validAccount]);
  const actions = useMemo(
    () =>
      result?.connections.map((c) => ({
        c,
        test: () => void run({ action: "browse", id: c.id }),
        reconnect: () => {
          found([]);
          customize(false);
          edit(c);
          type("");
          tell("");
        },
        disconnect: () => void run({ action: "disconnect", id: c.id }),
      })),
    [result, run],
  );
  const modes = useMemo(
    () =>
      (["desktop", "service", "cli"] as const).map((mode) => ({
        mode,
        pick: () => {
          type("");
          found([]);
          tell("");
          edit((d) => ({ ...d, mode, account: "", permission: "read" }));
        },
      })),
    [],
  );
  const rights = useMemo(
    () =>
      (["read", "create", "update"] as const).map((permission) => ({
        permission,
        pick: () => edit((d) => ({ ...d, permission })),
      })),
    [],
  );
  return (
    <View style={stack}>
      <Note theme={theme} title>
        Connections
      </Note>
      <ActionButton
        theme={theme}
        label="1Password"
        expanded={!!result}
        onPress={toggle}
        disabled={busy}
      />
      {result && !draft && (
        <>
          {actions?.map(({ c, test, reconnect, disconnect }) => (
            <View key={c.id} style={stack}>
              <Note theme={theme} title>
                {c.name} · {c.connected ? "Configured" : "Disconnected"}
              </Note>
              <Note theme={theme}>
                {c.account} · {c.mode} ·{" "}
                {!result.writes || c.permission === "read" ? "Read only" : c.permission}
              </Note>
              <View style={row}>
                {c.connected && (
                  <ActionButton
                    theme={theme}
                    label="Test connection"
                    onPress={test}
                    disabled={busy}
                  />
                )}
                <ActionButton theme={theme} label="Reconnect" onPress={reconnect} disabled={busy} />
                {c.connected && (
                  <ActionButton
                    theme={theme}
                    label="Disconnect"
                    onPress={disconnect}
                    disabled={busy}
                  />
                )}
              </View>
            </View>
          ))}
          <View style={row}>
            <ActionButton theme={theme} label="Add connection" onPress={start} disabled={busy} />
            <ActionButton
              theme={theme}
              label="Linked secrets"
              onPress={toggleLinks}
              disabled={busy}
            />
          </View>
          {links?.length === 0 && <Note theme={theme}>No linked secrets on this host.</Note>}
          {links?.map((l) => (
            <LinkRow
              key={l.scope + l.name + l.connection}
              theme={theme}
              link={l}
              connection={result.connections.find((c) => c.id === l.connection)}
            />
          ))}
          {links?.length ? (
            <Note theme={theme}>
              Use the variable menu to share a link. Edit the variable to repair it.
            </Note>
          ) : null}
        </>
      )}
      {draft && (
        <>
          <View style={row}>
            {modes.map(({ mode, pick }) => (
              <ActionButton
                key={mode}
                theme={theme}
                label={
                  mode === "service"
                    ? "Service account"
                    : mode === "desktop"
                      ? "Desktop app"
                      : "CLI"
                }
                variant={draft.mode === mode ? "primary" : "outline"}
                disabled={busy || !!draft.id}
                onPress={pick}
              />
            ))}
          </View>
          {draft.mode === "desktop" && !draft.id && (
            <View style={row}>
              {!suggestions.length ? (
                <ActionButton
                  theme={theme}
                  label="Find accounts on this host"
                  onPress={find}
                  disabled={busy}
                />
              ) : (
                <>
                  {suggestions.map((a) => (
                    <ActionButton
                      key={a.id}
                      theme={theme}
                      label={
                        a.domain +
                        (suggestions.filter((o) => o.domain === a.domain).length > 1
                          ? " · " + a.id.slice(-6)
                          : "")
                      }
                      onPress={a.pick}
                      disabled={busy}
                      variant={draft.account === a.id ? "primary" : "outline"}
                    />
                  ))}
                  <ActionButton
                    theme={theme}
                    label="Enter manually"
                    onPress={manual}
                    disabled={busy}
                  />
                </>
              )}
            </View>
          )}
          {!suggestions.length && (
            <>
              <Field
                theme={theme}
                label={draft.mode === "desktop" ? "Account name or ID" : "1Password account ID"}
                placeholder={draft.mode === "desktop" ? "Example Team" : undefined}
                value={draft.account ?? ""}
                onChangeText={account}
                disabled={busy || !!draft.id}
              />
              {!draft.id && (
                <Note theme={theme}>
                  {draft.mode === "desktop"
                    ? "Use the name at the top of the 1Password sidebar. If two accounts share a name, use the account ID."
                    : draft.mode === "cli"
                      ? "Use account_uuid from op account list --format json."
                      : "Use the ID of the account that owns the token. The token determines which vaults are accessible."}
                </Note>
              )}
            </>
          )}
          {custom ? (
            <>
              <Field
                theme={theme}
                label="Connection name (optional)"
                placeholder={suggested}
                value={draft.name ?? ""}
                onChangeText={name}
                disabled={busy}
              />
              <Note theme={theme}>
                {validLabel
                  ? "A label for this host. Leave it blank to use " + suggested + "."
                  : "Choose a unique name using letters, numbers, spaces, periods, underscores or hyphens."}
              </Note>
            </>
          ) : (
            validAccount && (
              <View style={row}>
                <Note theme={theme}>Save as {label}</Note>
                <ActionButton theme={theme} label="Rename" onPress={rename} disabled={busy} />
              </View>
            )
          )}
          {draft.mode === "service" &&
            (result?.encrypted ? (
              <Field
                theme={theme}
                label="Service account token"
                secure
                value={token}
                onChangeText={type}
                disabled={busy}
              />
            ) : (
              <Note theme={theme}>
                Enable encryption below before connecting a service account.
              </Note>
            ))}
          {draft.mode === "desktop" && (
            <Note theme={theme}>
              In 1Password on this host, turn on Settings → Developer → Integrate with 1Password
              SDKs. Then connect and approve the prompt.
            </Note>
          )}
          {result?.writes && draft.mode !== "cli" ? (
            <View style={row}>
              {rights.map(({ permission, pick }) => (
                <ActionButton
                  key={permission}
                  theme={theme}
                  label={
                    { read: "Read only", create: "Allow creation", update: "Allow updates" }[
                      permission
                    ]
                  }
                  variant={draft.permission === permission ? "primary" : "outline"}
                  onPress={pick}
                  disabled={busy}
                />
              ))}
            </View>
          ) : (
            <Note theme={theme}>Read only · No vault writes</Note>
          )}
          <View style={row}>
            <ActionButton theme={theme} label="Cancel" onPress={cancel} disabled={busy} />
            <ActionButton
              theme={theme}
              label="Connect"
              variant="primary"
              onPress={connect}
              disabled={
                busy ||
                !validAccount ||
                !validLabel ||
                (draft.mode === "service" && (!token || !result?.encrypted))
              }
            />
          </View>
        </>
      )}
      {message && <Note theme={theme}>{message}</Note>}
    </View>
  );
}

export function Picker({
  theme,
  move,
  onChoose,
}: Props & { move: boolean; onChoose(id: string, ref: string, alias: string): void }) {
  const rpc = useRpc(connections);
  const [options, set] = useState<Option[]>([]);
  const [path, select] = useState<Option[]>([]);
  const [query, filter] = useState("");
  const [manual, toggle] = useState(false);
  const [message, tell] = useState("");
  const [busy, wait] = useState(true);
  const [connection, vault, item] = path;
  const ready = move ? !!vault : path.length === 4;
  useEffect(() => {
    if (ready || manual) return;
    let active = true;
    wait(true);
    tell("");
    set([]);
    void rpc(
      connection
        ? { action: "browse", id: connection.id, vault: vault?.id, item: item?.id }
        : { action: "list" },
    )
      .then(
        (result) => {
          if (!active) return;
          const choices = connection
            ? result.options
            : result.connections
                .filter((c) => c.connected && (!move || (result.writes && c.permission !== "read")))
                .map((c) => ({ id: c.id, name: c.name }));
          set(choices);
          if (!choices.length)
            tell(
              connection
                ? "No supported entries."
                : move
                  ? result.writes
                    ? "A connection with creation access is required."
                    : "Vault writes are disabled pending verification."
                  : "Connect 1Password in Settings → Connections on this host.",
            );
          return;
        },
        () => {
          if (active) tell("Unable to browse. Check access or reconnect in Settings.");
        },
      )
      .finally(() => {
        if (active) wait(false);
      });
    return () => {
      active = false;
    };
  }, [connection, vault, item, manual, move, ready, rpc]);
  const choose = useCallback(
    (o: Option) => {
      select([...path, o]);
      filter("");
      if (move && connection) onChoose(connection.id, o.id, "");
      else if (item)
        onChoose(
          connection.id,
          "op://" + [vault.id, item.id, o.section, o.id].filter(Boolean).join("/"),
          (item.name + "_" + o.name)
            .toUpperCase()
            .replace(/[^A-Z0-9]+/g, "_")
            .replace(/^(?=\d)/, "_")
            .slice(0, 128),
        );
    },
    [path, connection, vault, item, onChoose, move],
  );
  const choices = useMemo(
    () =>
      options
        .filter((o) => o.name.toLowerCase().includes(query.toLowerCase()))
        .map((o) => ({ o, pick: () => choose(o) })),
    [options, query, choose],
  );
  const reset = useCallback(() => {
    select([]);
    filter("");
    toggle(false);
    onChoose("", "", "");
  }, [onChoose]);
  const advanced = useCallback(() => toggle(true), []);
  const enter = useCallback(
    (v: string) => {
      filter(v);
      onChoose(connection.id, v, "");
    },
    [connection, onChoose],
  );
  return (
    <View style={stack}>
      {connection && (
        <>
          <Note theme={theme} title>
            {path.map((o) => o.name).join("  /  ")}
          </Note>
          <ActionButton theme={theme} label="Change selection" onPress={reset} />
        </>
      )}
      {manual ? (
        <Field
          theme={theme}
          label="Field reference"
          value={query}
          onChangeText={enter}
          placeholder="op://Engineering/Service/password"
        />
      ) : (
        !ready && (
          <>
            {busy ? (
              <Note theme={theme}>Loading…</Note>
            ) : message ? (
              <Note theme={theme}>{message}</Note>
            ) : (
              <>
                <Field
                  theme={theme}
                  label={["Connection", "Vault", "Item", "Field"][path.length]}
                  placeholder="Search"
                  value={query}
                  onChangeText={filter}
                />
                <View style={row}>
                  {choices.slice(0, 50).map(({ o, pick }) => (
                    <ActionButton
                      key={o.id + o.section}
                      theme={theme}
                      label={
                        o.name +
                        (o.section ? " · " + o.section : "") +
                        (options.some((x) => x !== o && x.name === o.name) ? " · " + o.id : "")
                      }
                      onPress={pick}
                    />
                  ))}
                </View>
                {choices.length > 50 && (
                  <Note theme={theme}>
                    Showing 50 of {choices.length}. Refine the search to find more.
                  </Note>
                )}
                {!choices.length && <Note theme={theme}>No matches</Note>}
              </>
            )}
            {connection && !move && path.length === 1 && (
              <ActionButton theme={theme} label="Advanced · op:// reference" onPress={advanced} />
            )}
          </>
        )
      )}
    </View>
  );
}

function LinkRow({
  theme,
  link,
  connection,
}: Props & {
  link: z.infer<typeof linkedSecrets.output>["links"][number];
  connection?: ConnectionInfo;
}) {
  const [label, show] = useState("");
  const [busy, wait] = useState(false);
  const describe = useRpc(describeLink);
  const refresh = useCallback(async () => {
    if (!link.reference || !connection) return;
    wait(true);
    try {
      show((await describe({ connection: connection.id, reference: link.reference })).label);
    } catch {
      show("Unavailable · Reconnect or repair link");
    } finally {
      wait(false);
    }
  }, [link, connection, describe]);
  return (
    <View style={stack}>
      <Note theme={theme} title>
        {link.name} · {link.access}
      </Note>
      <Note theme={theme}>
        {link.scope} · {connection?.name ?? "Repair required"}
      </Note>
      {connection?.connected ? (
        <>
          <Note theme={theme}>{label || link.reference}</Note>
          <ActionButton
            theme={theme}
            label={busy ? "Checking…" : label ? "Refresh names" : "Check link"}
            onPress={refresh}
            disabled={busy}
          />
        </>
      ) : (
        <Note theme={theme}>{connection ? "Disconnected" : link.reference}</Note>
      )}
    </View>
  );
}
