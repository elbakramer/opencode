import { describe, expect, test } from "bun:test"
import path from "path"
import * as fs from "fs/promises"
import { PatchFileTool } from "../../src/tool/patch_file"
import { Instance } from "../../src/project/instance"
import { tmpdir } from "../fixture/fixture"
import { SessionID, MessageID } from "../../src/session/schema"

const baseCtx = {
  sessionID: SessionID.make("ses_test"),
  messageID: MessageID.make(""),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => {},
}

type AskInput = {
  permission: string
  patterns: string[]
  always: string[]
  metadata: {
    diff: string
    filepath: string
    files: Array<{
      filePath: string
      relativePath: string
      type: "add" | "update" | "delete" | "move"
      patch: string
      additions: number
      deletions: number
      movePath?: string
    }>
  }
}

type ToolCtx = typeof baseCtx & {
  ask: (input: AskInput) => Promise<void>
}

const execute = async (params: { patchText: string }, ctx: ToolCtx) => {
  const tool = await PatchFileTool.init()
  return tool.execute(params, ctx)
}

const makeCtx = () => {
  const calls: AskInput[] = []
  const ctx: ToolCtx = {
    ...baseCtx,
    ask: async (input) => {
      calls.push(input)
    },
  }
  return { ctx, calls }
}

describe("tool.patch_file unified diff", () => {
  test("requires patchText", async () => {
    const { ctx } = makeCtx()
    await expect(execute({ patchText: "" }, ctx)).rejects.toThrow("patchText is required")
  })

  test("rejects non-diff input", async () => {
    const { ctx } = makeCtx()
    await expect(execute({ patchText: "not a diff at all" }, ctx)).rejects.toThrow(
      "patch_file verification failed",
    )
  })

  test("applies a strict update with correct line numbers", async () => {
    await using fixture = await tmpdir({ git: true })
    const { ctx, calls } = makeCtx()

    await Instance.provide({
      directory: fixture.path,
      fn: async () => {
        const target = path.join(fixture.path, "greet.ts")
        await fs.writeFile(target, "export function greet(name: string) {\n  return `Hi ${name}`\n}\n", "utf-8")

        const patchText =
          "--- a/greet.ts\n" +
          "+++ b/greet.ts\n" +
          "@@ -1,3 +1,3 @@\n" +
          " export function greet(name: string) {\n" +
          "-  return `Hi ${name}`\n" +
          "+  return `Hello, ${name}!`\n" +
          " }\n"

        const result = await execute({ patchText }, ctx)

        expect(result.output).toMatch(/M greet\.ts/)
        expect(calls.length).toBe(1)
        const updated = await fs.readFile(target, "utf-8")
        expect(updated).toBe("export function greet(name: string) {\n  return `Hello, ${name}!`\n}\n")
      },
    })
  })

  test("creates a new file via /dev/null", async () => {
    await using fixture = await tmpdir({ git: true })
    const { ctx } = makeCtx()

    await Instance.provide({
      directory: fixture.path,
      fn: async () => {
        const patchText =
          "--- /dev/null\n" +
          "+++ b/nested/new.txt\n" +
          "@@ -0,0 +1,2 @@\n" +
          "+hello\n" +
          "+world\n"

        const result = await execute({ patchText }, ctx)

        expect(result.output).toMatch(/A nested\/new\.txt/)
        const created = await fs.readFile(path.join(fixture.path, "nested", "new.txt"), "utf-8")
        expect(created).toBe("hello\nworld\n")
      },
    })
  })

  test("deletes a file via /dev/null", async () => {
    await using fixture = await tmpdir({ git: true })
    const { ctx } = makeCtx()

    await Instance.provide({
      directory: fixture.path,
      fn: async () => {
        const target = path.join(fixture.path, "obsolete.txt")
        await fs.writeFile(target, "bye\n", "utf-8")

        const patchText =
          "--- a/obsolete.txt\n" + "+++ /dev/null\n" + "@@ -1,1 +0,0 @@\n" + "-bye\n"

        const result = await execute({ patchText }, ctx)

        expect(result.output).toMatch(/D obsolete\.txt/)
        await expect(fs.readFile(target, "utf-8")).rejects.toThrow()
      },
    })
  })

  test("treats line numbers as hints and locates by context", async () => {
    await using fixture = await tmpdir({ git: true })
    const { ctx } = makeCtx()

    await Instance.provide({
      directory: fixture.path,
      fn: async () => {
        const target = path.join(fixture.path, "file.txt")
        await fs.writeFile(target, "alpha\nbeta\ngamma\n", "utf-8")

        const patchText =
          "--- a/file.txt\n" +
          "+++ b/file.txt\n" +
          "@@ -10,3 +10,3 @@\n" +
          " alpha\n" +
          "-beta\n" +
          "+BETA\n" +
          " gamma\n"

        const result = await execute({ patchText }, ctx)
        expect(result.output).toMatch(/M file\.txt/)
        expect(await fs.readFile(target, "utf-8")).toBe("alpha\nBETA\ngamma\n")
      },
    })
  })

  test("accepts a hunk header with no line numbers (@@ @@)", async () => {
    await using fixture = await tmpdir({ git: true })
    const { ctx } = makeCtx()

    await Instance.provide({
      directory: fixture.path,
      fn: async () => {
        const target = path.join(fixture.path, "file.txt")
        await fs.writeFile(target, "alpha\nbeta\ngamma\n", "utf-8")

        const patchText =
          "--- a/file.txt\n" +
          "+++ b/file.txt\n" +
          "@@ @@\n" +
          " alpha\n" +
          "-beta\n" +
          "+BETA\n" +
          " gamma\n"

        const result = await execute({ patchText }, ctx)
        expect(result.output).toMatch(/M file\.txt/)
        expect(await fs.readFile(target, "utf-8")).toBe("alpha\nBETA\ngamma\n")
      },
    })
  })

  test("rejects update whose context does not match", async () => {
    await using fixture = await tmpdir({ git: true })
    const { ctx } = makeCtx()

    await Instance.provide({
      directory: fixture.path,
      fn: async () => {
        const target = path.join(fixture.path, "file.txt")
        await fs.writeFile(target, "one\ntwo\nthree\n", "utf-8")

        const patchText =
          "--- a/file.txt\n" +
          "+++ b/file.txt\n" +
          "@@ -1,3 +1,3 @@\n" +
          " one\n" +
          "-WRONG\n" +
          "+two!\n" +
          " three\n"

        await expect(execute({ patchText }, ctx)).rejects.toThrow("patch_file verification failed")
      },
    })
  })
})
