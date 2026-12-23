import { describe, expect, test } from "bun:test"
import { electronArgsForFolder, OPEN_FOLDER_ENV } from "./dev-open-folder"

describe("electronArgsForFolder", () => {
  test("hands the folder to Electron as the --project argument the packaged app receives", () => {
    const folder = "C:\\Users\\me\\Desktop\\ef harness\\Mi Proyecto ñ"
    const args = electronArgsForFolder({ [OPEN_FOLDER_ENV]: folder })
    expect(args).toBeDefined()
    expect(JSON.parse(args ?? "null")).toEqual(["--project", folder])
  })

  test("keeps the folder value exactly, including spaces and unicode, as one argument", () => {
    const folder = "/home/ana/mi proyecto/café"
    expect(JSON.parse(electronArgsForFolder({ [OPEN_FOLDER_ENV]: folder }) ?? "null")).toEqual(["--project", folder])
  })

  test("is undefined when the variable is unset, empty or blank, so a plain dev run is unchanged", () => {
    expect(electronArgsForFolder({})).toBeUndefined()
    expect(electronArgsForFolder({ [OPEN_FOLDER_ENV]: "" })).toBeUndefined()
    expect(electronArgsForFolder({ [OPEN_FOLDER_ENV]: "   " })).toBeUndefined()
  })
})
