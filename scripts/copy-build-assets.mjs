import fs from "node:fs";
import path from "node:path";

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dest);
    else copyFile(src, dest);
  }
}

copyFile(
  path.join("packages", "dictation", "src", "vocabulary", "gpt2.tiktoken"),
  path.join("packages", "dictation", "dist", "vocabulary", "gpt2.tiktoken"),
);
// `helper-client` compiles the Windows Job Object helper from the .cs next to the built module.
copyFile(
  path.join("packages", "sandbox", "src", "job-objects", "win32-job-helper.cs"),
  path.join("packages", "sandbox", "dist", "job-objects", "win32-job-helper.cs"),
);
// `compileJobHost` reads the C# host from beside the built module.
copyFile(
  path.join("packages", "sandbox", "src", "harness-run", "job-host.cs"),
  path.join("packages", "sandbox", "dist", "harness-run", "job-host.cs"),
);
copyFile(
  path.join("packages", "sandbox", "src", "tier-c-d-selector", "tier-c-broker.ps1"),
  path.join("packages", "sandbox", "dist", "tier-c-d-selector", "tier-c-broker.ps1"),
);
copyDir(
  path.join("packages", "meta-lab", "src", "benchmarks", "fixtures"),
  path.join("packages", "meta-lab", "dist", "benchmarks", "fixtures"),
);
