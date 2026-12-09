import type { PluginClientContext } from "@getpaseo/plugin/client";
import { OfficePanel } from "./client/office-panel";

export default function contribute(client: PluginClientContext) {
  return client.addFilePanel({
    id: "office-preview",
    title: "Office preview",
    icon: "FileText",
    files: { extensions: ["docx", "xlsx", "pptx"] },
    Component: OfficePanel,
  });
}
