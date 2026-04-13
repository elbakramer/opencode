export function detectLineEnding(content: string): "\r\n" | "\n" {
  const crlf = content.indexOf("\r\n")
  const lf = content.indexOf("\n")
  if (lf === -1) return "\n"
  if (crlf === -1) return "\n"
  return crlf < lf ? "\r\n" : "\n"
}

export function normalizeToLF(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
}

export function restoreLineEndings(text: string, ending: "\r\n" | "\n"): string {
  if (ending === "\n") return text
  return text.replace(/\n/g, "\r\n")
}

export function stripBom(content: string): { bom: string; text: string } {
  if (content.startsWith("\uFEFF")) {
    return { bom: "\uFEFF", text: content.slice(1) }
  }
  return { bom: "", text: content }
}

export function normalizeForFuzzyMatch(text: string): string {
  return normalizeToLF(text)
    .normalize("NFKC")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ")
}
