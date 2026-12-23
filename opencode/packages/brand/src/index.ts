// The brand in one place. A changed name or link is one line in brand.json, not a search through the app.
// The app ID, the data folder and the link type are deliberately not here: they never change, even if the name does,
// because people would lose their projects and settings.
import data from "../brand.json" with { type: "json" }

export const brand = data
export { rename, renameText, renameDictionary, KEEP, REWRITE } from "./rename"
