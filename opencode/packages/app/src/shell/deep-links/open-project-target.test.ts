import { describe, expect, test } from "bun:test"
import { findProjectTab, normalizeDirectory, type ProjectTabLike } from "./open-project-target"

const draft = (id: string, directory: string, server = "local"): ProjectTabLike & { id: string } => ({ type: "draft", server, directory, id })
const session = (id: string, server = "local"): ProjectTabLike & { id: string } => ({ type: "session", server, id })

describe("normalizeDirectory", () => {
  test("makes Windows spellings of one folder equal", () => {
    expect(normalizeDirectory("C:\\Users\\me\\ef-test-1")).toBe(normalizeDirectory("c:/users/me/ef-test-1/"))
  })

  test("keeps a root folder", () => {
    expect(normalizeDirectory("/")).toBe("/")
  })
})

describe("findProjectTab", () => {
  const none = () => undefined

  test("finds nothing when the folder has no tab, so a draft is opened", () => {
    expect(findProjectTab([draft("a", "C:\\one")], "local", "C:\\two", none)).toBeUndefined()
  })

  test("finds the existing draft of the folder instead of a second one", () => {
    const tabs = [draft("a", "C:\\one"), draft("b", "C:\\two")]
    expect(findProjectTab(tabs, "local", "c:/two/", none)).toBe(tabs[1])
  })

  test("finds the newest session tab of the folder when there is no draft", () => {
    const tabs = [session("s1"), session("s2"), session("s3")]
    const info = (tab: ProjectTabLike & { id: string }) => (tab.id === "s3" ? "C:\\other" : "C:\\one")
    expect(findProjectTab(tabs, "local", "C:\\one", info)).toBe(tabs[1])
  })

  test("prefers a draft over a session tab of the same folder", () => {
    const tabs = [session("s1"), draft("d1", "C:\\one")]
    expect(findProjectTab(tabs, "local", "C:\\one", () => "C:\\one")).toBe(tabs[1])
  })

  test("ignores tabs of another server", () => {
    expect(findProjectTab([draft("a", "C:\\one", "remote")], "local", "C:\\one", none)).toBeUndefined()
  })
})
