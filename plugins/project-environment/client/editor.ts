import { variableInput } from "../shared/environment";
import type { z } from "zod";

type VariableInput = z.infer<typeof variableInput>;
function validationMessage(issue: z.core.$ZodIssue, name: string) {
  switch (issue.path[0]) {
    case "name":
      if (!name) return "nameRequired";
      if (/^[0-9]/.test(name)) return "nameLeadingDigit";
      if (/[a-z]/.test(name)) return "nameLowercase";
      if (issue.code === "too_big") return "nameTooLong";
      return "nameCharacters";
    case "description":
      return "descriptionTooLong";
    case "value":
      if (issue.code === "too_small") return "valueRequired";
      if (issue.code === "too_big") return "valueTooLong";
      return "valueNull";
    case "proxyMethod":
      return "methodInvalid";
    default:
      return "endpointInvalid";
  }
}
interface EditorActions {
  save(variable: VariableInput): Promise<void>;
}
interface EditorState {
  name: string;
  description: string;
  value: string;
  revision: number;
  status: "idle" | "pending" | "saved" | "error";
  message:
    | ""
    | ReturnType<typeof validationMessage>
    | "alreadyExists"
    | "saving"
    | "saveError"
    | { name: string };
}

export class EnvironmentEditor {
  private state: EditorState = {
    name: "",
    description: "",
    value: "",
    revision: 0,
    status: "idle",
    message: "",
  };
  private listeners = new Set<() => void>();
  constructor(private actions: EditorActions) {}
  getState = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(patch: Partial<EditorState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  set(field: "name" | "description" | "value", value: string) {
    if (this.state.status === "pending") return;
    this.publish({ [field]: value, status: "idle", message: "" });
  }
  async save(
    existingNames: string[] = [],
    proxyUrl?: string,
    proxyMethod?: VariableInput["proxyMethod"],
  ) {
    if (this.state.status === "pending") return;
    const result = variableInput.safeParse({
      ...this.state,
      proxyUrl,
      proxyMethod: proxyUrl ? proxyMethod : undefined,
    });
    if (!result.success) {
      this.publish({
        status: "error",
        message: validationMessage(result.error.issues[0], this.state.name),
      });
      return;
    }
    if (existingNames.includes(result.data.name)) {
      this.publish({
        status: "error",
        message: "alreadyExists",
      });
      return;
    }
    this.publish({
      status: "pending",
      value: "",
      revision: this.state.revision + 1,
      message: "saving",
    });
    try {
      await this.actions.save(result.data);
      this.publish({
        name: "",
        description: "",
        status: "saved",
        revision: this.state.revision + 1,
        message: { name: result.data.name },
      });
    } catch {
      this.publish({
        status: "error",
        message: "saveError",
      });
    }
  }
}
