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
copyDir(
  path.join("packages", "meta-lab", "src", "benchmarks", "fixtures"),
  path.join("packages", "meta-lab", "dist", "benchmarks", "fixtures"),
);
