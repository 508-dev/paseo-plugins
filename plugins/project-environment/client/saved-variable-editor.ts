import { variableInput, type EditAccess } from "../shared/environment";
import type { z } from "zod";
interface SavedVariableActions {
  save(variable: z.infer<typeof variableInput>, access?: EditAccess): Promise<void>;
  remove?(name: string): Promise<void>;
}
interface SavedVariableState {
  mode: "view" | "edit" | "confirm-remove" | "removed";
  status: "idle" | "loading" | "pending" | "success" | "error";
  canSave: boolean;
  askFirst?: boolean;
  description: string;
  value: string;
  message:
    | ""
    | "revealError"
    | "saving"
    | "updated"
    | "updateError"
    | "removing"
    | "removed"
    | "removeError";
}

export class SavedVariableEditor {
  private state: SavedVariableState = {
    mode: "view",
    status: "idle",
    canSave: false,
    description: "",
    value: "",
    message: "",
  };
  private listeners = new Set<() => void>();
  constructor(
    readonly name: string,
    private actions: SavedVariableActions,
  ) {}
  getState = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(patch: Partial<SavedVariableState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  private loadId = 0;
  private initialAccess?: boolean;
  private initialValue = "";
  private initialDescription = "";

  async beginEdit(description: string, read?: () => Promise<string>, askFirst?: boolean) {
    if (this.state.status === "pending") return;
    const loadId = ++this.loadId;
    this.initialDescription = description;
    this.initialAccess = askFirst;
    this.initialValue = "";
    this.publish({
      mode: "edit",
      askFirst,
      status: read ? "loading" : "idle",
      description,
      value: "",
      canSave: false,
      message: "",
    });
    if (!read) return;
    try {
      const value = await read();
      if (loadId !== this.loadId) return;
      this.initialValue = value;
      this.publish({ value, status: "idle" });
    } catch {
      if (loadId === this.loadId) this.publish({ status: "error", message: "revealError" });
    }
  }
  set(field: "description" | "value", text: string) {
    this.change({ [field]: text });
  }
  setAccess = (askFirst: boolean) => {
    if (this.initialAccess !== undefined) this.change({ askFirst });
  };
  private change(patch: Partial<Pick<SavedVariableState, "description" | "value" | "askFirst">>) {
    if (
      this.state.mode !== "edit" ||
      this.state.status === "pending" ||
      this.state.status === "loading" ||
      this.state.message === "revealError"
    )
      return;
    const draft = { ...this.state, ...patch };
    const changed =
      draft.askFirst !== this.initialAccess ||
      draft.value !== this.initialValue ||
      draft.description !== this.initialDescription;
    this.publish({
      ...patch,
      canSave: changed && variableInput.safeParse({ ...draft, name: this.name }).success,
      status: "idle",
      message: "",
    });
  }
  cancel = () => {
    if (this.state.status === "pending") return;
    this.loadId += 1;
    this.initialValue = "";
    this.initialDescription = "";
    this.publish({
      mode: "view",
      status: "idle",
      value: "",
      description: "",
      canSave: false,
      message: "",
    });
  };
  confirmRemove = () => {
    if (this.state.mode !== "view" || this.state.status === "pending") return;
    this.publish({ mode: "confirm-remove", status: "idle", message: "" });
  };
  async save() {
    if (!this.state.canSave || this.state.status === "pending") return;
    const parsed = variableInput.parse({
      name: this.name,
      description: this.state.description,
      value: this.state.value,
    });
    this.publish({ status: "pending", message: "saving" });
    try {
      await this.actions.save(
        parsed,
        this.initialAccess === undefined
          ? undefined
          : {
              previous: this.initialAccess,
              askFirst: !!this.state.askFirst,
              only:
                parsed.value === this.initialValue &&
                parsed.description === this.initialDescription,
            },
      );
      this.initialValue = "";
      this.initialDescription = "";
      this.publish({
        mode: "view",
        status: "success",
        value: "",
        description: "",
        canSave: false,
        message: "updated",
      });
    } catch {
      this.publish({ status: "error", message: "updateError" });
    }
  }
  async remove() {
    if (
      !this.actions.remove ||
      this.state.mode !== "confirm-remove" ||
      this.state.status === "pending"
    )
      return;
    this.publish({ status: "pending", message: "removing" });
    try {
      await this.actions.remove(this.name);
      this.publish({ mode: "removed", status: "success", message: "removed" });
    } catch {
      this.publish({ status: "error", message: "removeError" });
    }
  }
}
