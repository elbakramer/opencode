import z from "zod"
import * as path from "path"
import * as fs from "fs/promises"
import { parsePatch, applyPatch } from "diff"
import { Tool } from "./tool"
import { Instance } from "../project/instance"
import DESCRIPTION from "./patch_file.txt"
import { commitFileChanges, type FileChange } from "./apply_patch"

type ParsedDiff = ReturnType<typeof parsePatch>[number]

const PatchFileParams = z.object({
  patchText: z.string().describe("A unified diff describing all file changes"),
})

const DEV_NULL = "/dev/null"

const HUNK_HEADER_RE = /^@@.*@@\s*$/
const STRICT_HUNK_HEADER_RE = /^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/

function normalizeHunkHeaders(text: string): string {
  const lines = text.split("\n")
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!HUNK_HEADER_RE.test(line) || STRICT_HUNK_HEADER_RE.test(line)) {
      out.push(line)
      continue
    }
    let oldCount = 0
    let newCount = 0
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]
      if (l.startsWith("@@") || l.startsWith("--- ") || l.startsWith("+++ ") || l.startsWith("diff --git ")) break
      if (l.startsWith(" ")) {
        oldCount++
        newCount++
      } else if (l.startsWith("-")) oldCount++
      else if (l.startsWith("+")) newCount++
      else if (l.startsWith("\\")) continue
      else break
    }
    out.push(`@@ -1,${oldCount} +1,${newCount} @@`)
  }
  return out.join("\n")
}

function stripPrefix(name: string | undefined): string | undefined {
  if (!name) return undefined
  if (name === DEV_NULL) return name
  return name.replace(/^[ab]\//, "")
}

function classify(parsed: ParsedDiff): { kind: "add" | "delete" | "update"; oldName?: string; newName?: string } {
  const oldName = stripPrefix(parsed.oldFileName)
  const newName = stripPrefix(parsed.newFileName)
  if (!oldName && !newName) {
    throw new Error("patch_file verification failed: hunk is missing both old and new file headers")
  }
  if (oldName === DEV_NULL) return { kind: "add", newName }
  if (newName === DEV_NULL) return { kind: "delete", oldName }
  return { kind: "update", oldName, newName }
}

export const PatchFileTool = Tool.define("patch_file", {
  description: DESCRIPTION,
  parameters: PatchFileParams,
  async execute(params, ctx) {
    if (!params.patchText || !params.patchText.trim()) {
      throw new Error("patchText is required")
    }

    let parsedDiffs: ParsedDiff[]
    try {
      parsedDiffs = parsePatch(normalizeHunkHeaders(params.patchText))
    } catch (error) {
      throw new Error(`patch_file verification failed: ${error}`)
    }

    const diffsWithHunks = parsedDiffs.filter((d) => d.hunks && d.hunks.length > 0)
    if (diffsWithHunks.length === 0) {
      throw new Error("patch_file verification failed: no hunks found")
    }

    const changes: FileChange[] = []

    for (const parsed of diffsWithHunks) {
      const info = classify(parsed)

      if (info.kind === "add") {
        if (!info.newName) {
          throw new Error("patch_file verification failed: added file is missing '+++' header")
        }
        const filePath = path.resolve(Instance.directory, info.newName)
        const exists = await fs.stat(filePath).catch(() => null)
        if (exists) {
          throw new Error(`patch_file verification failed: file already exists: ${info.newName}`)
        }
        const lines: string[] = []
        for (const hunk of parsed.hunks) {
          for (const line of hunk.lines) {
            if (line.startsWith("+")) lines.push(line.slice(1))
            else if (line.startsWith("\\")) continue
            else {
              throw new Error(
                `patch_file verification failed: add hunk for ${info.newName} must contain only '+' lines`,
              )
            }
          }
        }
        let newContent = lines.join("\n")
        if (!newContent.endsWith("\n")) newContent += "\n"
        changes.push({ filePath, oldContent: "", newContent, type: "add" })
        continue
      }

      if (info.kind === "delete") {
        if (!info.oldName) {
          throw new Error("patch_file verification failed: deleted file is missing '---' header")
        }
        const filePath = path.resolve(Instance.directory, info.oldName)
        const oldContent = await fs.readFile(filePath, "utf-8").catch(() => {
          throw new Error(`patch_file verification failed: file to delete not found: ${info.oldName}`)
        })
        changes.push({ filePath, oldContent, newContent: "", type: "delete" })
        continue
      }

      // update (or rename+update)
      if (!info.oldName || !info.newName) {
        throw new Error("patch_file verification failed: update hunk is missing '---' or '+++' header")
      }
      const filePath = path.resolve(Instance.directory, info.oldName)
      const stats = await fs.stat(filePath).catch(() => null)
      if (!stats || stats.isDirectory()) {
        throw new Error(`patch_file verification failed: file to update not found: ${info.oldName}`)
      }
      const oldContent = await fs.readFile(filePath, "utf-8")
      const applied = applyPatch(oldContent, parsed, { fuzzFactor: 0 })
      if (applied === false) {
        throw new Error(
          `patch_file verification failed: hunks did not apply cleanly to ${info.oldName}. ` +
            `Re-read the file and ensure '@@ -l,s +l,s @@' line numbers and context lines match exactly.`,
        )
      }
      const movePath =
        info.oldName !== info.newName ? path.resolve(Instance.directory, info.newName) : undefined
      changes.push({
        filePath,
        oldContent,
        newContent: applied,
        type: movePath ? "move" : "update",
        movePath,
      })
    }

    return commitFileChanges(ctx, changes)
  },
})
