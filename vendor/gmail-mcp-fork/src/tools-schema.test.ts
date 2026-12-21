import { describe, expect, it } from "vitest";
import { InlineImageSchema, toMcpTools, toolDefinitions } from "./tools.js";

describe("tool schemas (Zod v4 JSON Schema conversion)", () => {
  it("converts every tool definition to an object JSON Schema without $schema", () => {
    const mcpTools = toMcpTools(toolDefinitions);
    expect(mcpTools.length).toBe(toolDefinitions.length);
    for (const tool of mcpTools) {
      expect(tool.inputSchema.type).toBe("object");
      expect("$schema" in tool.inputSchema).toBe(false);
    }
  });

  it("includes expected properties on send_email", () => {
    const sendEmail = toMcpTools(toolDefinitions).find((t) => t.name === "send_email");
    expect(sendEmail).toBeDefined();
    const props = (sendEmail!.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
    expect(Object.keys(props)).toEqual(expect.arrayContaining(["to", "subject", "body", "inlineImages"]));
  });

  it("enforces InlineImageSchema refine constraints", () => {
    expect(InlineImageSchema.safeParse({ cid: "logo", path: "/tmp/logo.png" }).success).toBe(true);
    expect(
      InlineImageSchema.safeParse({ cid: "logo", content: "AAAA", contentType: "image/png" }).success,
    ).toBe(true);
    expect(InlineImageSchema.safeParse({ cid: "logo" }).success).toBe(false);
    expect(
      InlineImageSchema.safeParse({
        cid: "logo",
        path: "/tmp/logo.png",
        content: "AAAA",
        contentType: "image/png",
      }).success,
    ).toBe(false);
    expect(InlineImageSchema.safeParse({ cid: "logo", content: "AAAA" }).success).toBe(false);
  });
});
