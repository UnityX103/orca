export type VideoChapter = { time: number; label: string }

const PREFIX = 'orca-video:'

export function parseVideoChapters(title?: string): VideoChapter[] {
  if (!title?.startsWith(PREFIX) || title.length > 8192) {
    return []
  }
  const chapters = new Map<number, string>()
  for (const entry of title.slice(PREFIX.length).split('|', 100)) {
    const match = /^(\d{1,7}(?:\.\d{1,3})?)\s+(.{1,120})$/u.exec(entry.trim())
    if (match) {
      const time = Number(match[1])
      if (!chapters.has(time)) {
        chapters.set(time, match[2]!.trim())
      }
    }
  }
  return Array.from(chapters, ([time, label]) => ({ time, label })).sort((a, b) => a.time - b.time)
}
