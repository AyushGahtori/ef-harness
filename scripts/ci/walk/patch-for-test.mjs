// The installed app refuses a remote debugging port, as it should: a released app must not open one. The walk has to
// drive the window, so this changes the one call in the copy installed for the test, after the installer ran. The
// installer itself is not changed, and nothing that is shipped has this.
//
//   node scripts/ci/walk/patch-for-test.mjs "<install folder>\resources\app.asar"
import fs from "node:fs";

const file = process.argv[2];
const bytes = fs.readFileSync(file);
// Same length, so nothing in the archive moves. The call that would take the switch away now only asks whether it is there.
const from = Buffer.from("commandLine.removeSwitch(");
const to = Buffer.from("commandLine.hasSwitch   (");
let count = 0;
for (let at = bytes.indexOf(from); at >= 0; at = bytes.indexOf(from, at + 1)) {
  to.copy(bytes, at);
  count += 1;
}
if (count !== 1) throw new Error(`expected one place to change in ${file}, found ${String(count)}`);
fs.writeFileSync(file, bytes);
console.log("the test's copy of the app now keeps the debugging port it is started with");
