import { sorted } from "./sorted";
import type { z } from "zod";
import type { listVariables, variableMetadata } from "../shared/environment";
type Metadata = z.infer<typeof variableMetadata>;

// Build draft text exclusively from validated aliases and operation IDs.
export function secretChoices(data: z.infer<typeof listVariables.output>, search: string) {
  const available = new Map<string, { scope: string; variable: Metadata }>();
  for (const variable of data.hostVariables)
    if (!data.disabledHost.includes(variable.name))
      available.set(variable.name, { scope: "Host", variable });
  for (const variable of data.variables)
    available.set(variable.name, { scope: "Project", variable });
  for (const variable of data.workspaceVariables)
    available.set(variable.name, { scope: "Workspace", variable });
  const query = search.trim().toLowerCase();
  return sorted(available.values(), (a, b) => a.variable.name.localeCompare(b.variable.name))
    .flatMap(({ scope, variable }) => {
      const { name, proxyUrl, proxyMethod, askFirst, requests } = variable;
      const automatic = !askFirst || (scope !== "Workspace" && data.allowedDefaults.includes(name));
      if (!proxyUrl)
        return [
          {
            name,
            scope,
            policy: automatic ? "Automatic" : "Ask first",
            destination: "",
            text: "Use " + name + " via project_environment_run. ",
          },
        ];
      return [
        { id: "default", method: proxyMethod ?? "GET", url: proxyUrl },
        ...(requests ?? []),
      ].map((op) => ({
        name: name + " · " + op.id,
        scope,
        policy: "Protected",
        destination: op.method + " " + op.url,
        text: "Use " + name + " via project_environment_request with operation " + op.id + ". ",
      }));
    })
    .filter((c) => [c.name, c.destination, c.scope].some((s) => s.toLowerCase().includes(query)));
}
