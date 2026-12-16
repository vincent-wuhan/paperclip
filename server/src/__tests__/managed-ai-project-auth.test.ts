import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertManagedAiProjectAuth } from "../services/ai-connection-runtime.js";

/**
 * assertManagedAiProjectAuth decides whether an agent's PROJECT carries its own
 * authentication settings, which would fight with a managed AI connection.
 *
 * The walk must start from the directory the agent will run in. Without one
 * there is nothing to answer: the run-time caller passes no cwd because the
 * execution workspace does not exist yet, and it used to fall back to the
 * server process's cwd. On a desktop build that is inside the app bundle, and
 * walking up from there passes through the user's home directory — so
 * ~/.claude/settings.json, the user's own Claude Code credentials, made every
 * managed connection unusable for anyone who uses Claude Code on the machine.
 */

describe("assertManagedAiProjectAuth", () => {
  let root: string;
  let project: string;
  let clean: string;

  beforeAll(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "managed-ai-auth-")));
    project = path.join(root, "project");
    clean = path.join(root, "clean");
    await mkdir(path.join(project, ".claude"), { recursive: true });
    await mkdir(path.join(clean, ".claude"), { recursive: true });
    await writeFile(path.join(project, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: "x" } }));
    await writeFile(path.join(clean, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_MODEL: "m" } }));
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("still reports a project that carries its own auth settings", async () => {
    await expect(
      assertManagedAiProjectAuth({ cwd: project }, "anthropic"),
    ).rejects.toMatchObject({ details: { code: "ai_connection_incompatible" } });
  });

  it("walks up from the project and finds a parent's settings", async () => {
    const nested = path.join(project, "a", "b");
    await mkdir(nested, { recursive: true });
    await expect(
      assertManagedAiProjectAuth({ cwd: nested }, "anthropic"),
    ).rejects.toMatchObject({ details: { code: "ai_connection_incompatible" } });
  });

  it("passes a project whose settings carry no auth", async () => {
    await expect(assertManagedAiProjectAuth({ cwd: clean }, "anthropic")).resolves.toBeUndefined();
  });

  it("does not guess a directory when none is known", async () => {
    // The server's cwd is not the agent's project. Whatever is up that chain
    // (on a real machine: the user's home and its Claude Code credentials) must
    // not turn into a conflict.
    const cwd = process.cwd();
    try {
      // Make the fallback chain look like a project that carries auth settings:
      // if the implementation fell back to process.cwd(), this would throw.
      process.chdir(project);
      await expect(assertManagedAiProjectAuth({}, "anthropic")).resolves.toBeUndefined();
      await expect(assertManagedAiProjectAuth({ cwd: "   " }, "anthropic")).resolves.toBeUndefined();
      await expect(assertManagedAiProjectAuth({ cwd: 42 }, "anthropic")).resolves.toBeUndefined();
    } finally {
      process.chdir(cwd);
    }
  });

  it("keeps the checks that do not depend on a directory", async () => {
    // Authentication overrides passed on the command line are rejected with or without a cwd.
    for (const config of [{}, { cwd: clean }]) {
      await expect(
        assertManagedAiProjectAuth({ ...config, args: ["--settings", "/tmp/x.json"] }, "anthropic"),
      ).rejects.toMatchObject({ details: { code: "ai_connection_incompatible" } });
      await expect(
        assertManagedAiProjectAuth({ ...config, extraArgs: ["--api-key=sk-test"] }, "anthropic"),
      ).rejects.toMatchObject({ details: { code: "ai_connection_incompatible" } });
    }
  });

  it("walks the OpenAI/Codex config for the openai provider", async () => {
    const codex = path.join(root, "codex");
    await mkdir(path.join(codex, ".codex"), { recursive: true });
    await writeFile(path.join(codex, ".codex", "config.toml"), 'model_provider = "x"\n');
    await expect(
      assertManagedAiProjectAuth({ cwd: codex }, "openai"),
    ).rejects.toMatchObject({ details: { code: "ai_connection_incompatible" } });
  });
});
