import { type PluginFilePanelProps, useFileBytes } from "@getpaseo/plugin/client";
import { Loading } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { ScrollView, Text, View } from "react-native";
import { maxFileBytes, previewOffice } from "./office";

export function OfficePanel(props: PluginFilePanelProps) {
  if (props.file.size > maxFileBytes) {
    return (
      <Text style={{ margin: 16, color: props.theme.colors.statusDanger }}>
        Files over 12 MB exceed the preview limit.
      </Text>
    );
  }
  return <OfficeContents {...props} />;
}

function OfficeContents({ file, theme }: PluginFilePanelProps) {
  const source = useFileBytes(file);
  const bytes = source.status === "ready" ? source.bytes : undefined;
  const result = useMemo(() => {
    if (!bytes) return undefined;
    try {
      return { preview: previewOffice(bytes, file.extension) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Unable to read Office file." };
    }
  }, [bytes, file.extension]);
  if (source.status === "loading") return <Loading />;
  if (source.status === "error" || result?.error) {
    return (
      <Text style={{ margin: 16, color: theme.colors.statusDanger }}>
        {source.status === "error" ? source.error.message : result?.error}
      </Text>
    );
  }

  const foreground = theme.colors.foreground;
  const sheet = file.extension === "xlsx";
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 20 }}>
      {result?.preview?.sections.map((section, index) => (
        <View key={index} style={{ gap: 8 }}>
          <Text
            accessibilityRole="header"
            style={{ color: foreground, fontSize: 18, fontWeight: "600" }}
          >
            {section.title}
          </Text>
          {section.rows.length === 0 ? (
            <Text style={{ color: foreground }}>No readable text.</Text>
          ) : sheet ? (
            <ScrollView horizontal>
              <View>
                {section.rows.map((row, rowIndex) => (
                  <View key={rowIndex} style={{ flexDirection: "row" }}>
                    {row.map((cell, columnIndex) => (
                      <Text
                        key={columnIndex}
                        selectable
                        style={{
                          color: foreground,
                          width: 132,
                          padding: 6,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                        }}
                      >
                        {cell}
                      </Text>
                    ))}
                  </View>
                ))}
              </View>
            </ScrollView>
          ) : (
            section.rows.map(([text], rowIndex) => (
              <Text key={rowIndex} selectable style={{ color: foreground }}>
                {text}
              </Text>
            ))
          )}
        </View>
      ))}
      {result?.preview?.sections.length === 0 && (
        <Text style={{ color: foreground }}>No readable Office content.</Text>
      )}
      {result?.preview?.truncated && (
        <Text style={{ color: foreground }}>
          Preview limit reached. More content is available in the original file.
        </Text>
      )}
    </ScrollView>
  );
}
