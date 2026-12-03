import { describe, expect, it, vi } from "vitest";
import { writeReply } from "../client/insert-reply";

function composer(prompt = "") {
  return { prompt, setPrompt: vi.fn(), focus: vi.fn().mockResolvedValue(undefined) };
}

describe("writeReply", () => {
  it("writes an editable draft before handing back the focus action", async () => {
    const target = composer();
    const focus = writeReply(target, "Check fonts first");
    expect(target.setPrompt).toHaveBeenCalledWith("Check fonts first");
    expect(target.focus).not.toHaveBeenCalled();
    await focus();
    expect(target.focus).toHaveBeenCalledWith({ selection: { start: 17, end: 17 } });
  });

  it.each(["My own instructions", " ", "\n", "\t"])("preserves an existing draft %j", (prompt) => {
    const target = composer(prompt);
    expect(() => writeReply(target, "Merge now")).toThrow("Clear your draft");
    expect(target.setPrompt).not.toHaveBeenCalled();
    expect(target.focus).not.toHaveBeenCalled();
  });

  it("refuses an unavailable composer", () => {
    expect(() => writeReply(undefined, "Merge now")).toThrow("unavailable");
  });
});
