import type { BenchmarkApp } from "../types.js";

const PACKAGE_JSON = JSON.stringify(
  {
    name: "doc-intake",
    private: true,
    type: "module",
    scripts: {
      start: "node server.mjs",
    },
    dependencies: {
      express: "^5.0.0",
    },
  },
  null,
  2,
) + "\n";

const VALIDATE_MJS = `const ALLOWED_EXTENSIONS = new Set([".txt", ".pdf", ".png"]);
export const MAX_UPLOAD_BYTES = 1024 * 1024;

export function sanitizeFilename(raw) {
  const base = String(raw || "upload.txt").split(/[\\\\/]/).pop() || "upload.txt";
  const safe = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\\.+/, "");
  return safe.length > 0 ? safe : "upload.txt";
}

export function validateSubmission(input) {
  const errors = {};
  const fullName = typeof input?.fullName === "string" ? input.fullName.trim() : "";
  const email = typeof input?.email === "string" ? input.email.trim() : "";
  const notes = typeof input?.notes === "string" ? input.notes.trim() : "";
  if (fullName.length < 2) errors.fullName = "Full name must be at least 2 characters";
  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) errors.email = "Enter a valid email address";
  if (notes.length > 500) errors.notes = "Notes must be 500 characters or less";

  if (input?.file) {
    const safeName = sanitizeFilename(input.file.filename);
    const dot = safeName.lastIndexOf(".");
    const ext = dot >= 0 ? safeName.slice(dot).toLowerCase() : "";
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      errors.file = "Only .txt, .pdf, and .png files are allowed";
    }
    const size = Number(input.file.size ?? 0);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_UPLOAD_BYTES) {
      errors.file = "File must be between 1 byte and 1 MB";
    }
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: { fullName, email, notes } };
}
`;

const MULTIPART_MJS = `import { MAX_UPLOAD_BYTES, sanitizeFilename } from "./validate.mjs";

export function parseMultipart(bodyBuffer, contentType) {
  const match = /boundary=([^;\\s]+)/i.exec(contentType || "");
  if (!match) throw new Error("Missing multipart boundary");
  const boundary = match[1].replace(/^"|"$/g, "");
  const raw = bodyBuffer.toString("latin1");
  const delimiter = \`--\${boundary}\`;
  const parts = raw.split(delimiter).slice(1, -1);
  const fields = {};
  let file = null;
  for (const part of parts) {
    const trimmed = part.startsWith("\\r\\n") ? part.slice(2) : part;
    const sep = trimmed.indexOf("\\r\\n\\r\\n");
    if (sep < 0) continue;
    const headerText = trimmed.slice(0, sep);
    const bodyText = trimmed.slice(sep + 4).replace(/\\r\\n$/, "");
    const nameMatch = /name="([^"]+)"/i.exec(headerText);
    if (!nameMatch) continue;
    const fileMatch = /filename="([^"]*)"/i.exec(headerText);
    if (fileMatch && fileMatch[1]) {
      const data = Buffer.from(bodyText, "latin1");
      if (data.length > MAX_UPLOAD_BYTES) {
        throw new Error("Uploaded file exceeds size limit");
      }
      file = {
        filename: sanitizeFilename(fileMatch[1]),
        size: data.length,
        data,
      };
    } else if (!fileMatch) {
      fields[nameMatch[1]] = Buffer.from(bodyText, "latin1").toString("utf8");
    }
  }
  return { fields, file };
}
`;

const STORE_MJS = `import fs from "node:fs";
import path from "node:path";

export function createSubmissionStore(dataDir) {
  const filePath = path.join(dataDir, "submissions.json");
  const uploadsDir = path.join(dataDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });

  function readAll() {
    if (!fs.existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      console.error("Failed to read submissions", error);
      return [];
    }
  }

  function writeAll(items) {
    fs.writeFileSync(filePath, JSON.stringify(items, null, 2), "utf8");
  }

  return {
    list() {
      return readAll();
    },
    add(record, file) {
      const items = readAll();
      const id = items.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
      let storedFile = null;
      if (file) {
        const storedName = \`\${id}-\${file.filename}\`;
        fs.writeFileSync(path.join(uploadsDir, storedName), file.data);
        storedFile = { name: file.filename, size: file.size };
      }
      const next = {
        id,
        fullName: record.fullName,
        email: record.email,
        notes: record.notes,
        file: storedFile,
        createdAt: new Date().toISOString(),
      };
      items.push(next);
      writeAll(items);
      return next;
    },
  };
}
`;

const APP_MJS = `import path from "node:path";
import express from "express";
import { parseMultipart } from "./multipart.mjs";
import { createSubmissionStore } from "./store.mjs";
import { MAX_UPLOAD_BYTES, validateSubmission } from "./validate.mjs";

export function createUploadApp(dataDir = process.env.UPLOAD_DIR || "./data") {
  const store = createSubmissionStore(path.resolve(dataDir));
  const app = express();
  app.use(express.static(path.resolve(process.cwd(), "public")));

  app.get("/api/submissions", (_req, res) => {
    res.json(store.list());
  });

  app.post("/api/submissions", (req, res) => {
    const contentType = req.headers["content-type"] || "";
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_UPLOAD_BYTES + 65_536) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        return res.status(413).json({ error: "Payload exceeds 1 MB upload limit" });
      }
      try {
        const buffer = Buffer.concat(chunks);
        let payload;
        let uploadedFile = null;
        if (contentType.includes("multipart/form-data")) {
          const parsed = parseMultipart(buffer, contentType);
          payload = { ...parsed.fields, ...(parsed.file ? { file: parsed.file } : {}) };
          uploadedFile = parsed.file;
        } else {
          payload = JSON.parse(buffer.toString("utf8") || "{}");
        }
        const checked = validateSubmission(payload);
        if (!checked.ok) {
          return res.status(400).json({ error: "Validation failed", errors: checked.errors });
        }
        const saved = store.add(checked.value, uploadedFile);
        res.status(201).json(saved);
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : "Invalid submission" });
      }
    });
  });

  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  });

  return { app, store };
}
`;

const INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Document Intake</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; }
    main { max-width: 600px; margin: 24px auto; padding: 20px; background: #fff; border-radius: 10px; }
    label { display: block; margin-top: 10px; font-weight: 600; }
    input, textarea { width: 100%; padding: 8px; margin-top: 4px; border: 1px solid #cbd5e1; border-radius: 6px; }
    button { margin-top: 12px; padding: 8px 16px; border-radius: 6px; border: 1px solid #334155; background: #0f172a; color: #fff; cursor: pointer; }
    .error { color: #b91c1c; }
    .ok { color: #166534; }
  </style>
</head>
<body>
  <main>
    <h1>Document Intake</h1>
    <form id="intake-form" novalidate>
      <label for="full-name">Full name</label>
      <input id="full-name" name="fullName" type="text" required />

      <label for="email">Email</label>
      <input id="email" name="email" type="email" required />

      <label for="notes">Notes</label>
      <textarea id="notes" name="notes" rows="3"></textarea>

      <label for="attachment">Attachment (.txt, .pdf, .png)</label>
      <input id="attachment" name="attachment" type="file" accept=".txt,.pdf,.png" />

      <p id="status-msg" role="status"></p>
      <p id="error-msg" role="alert" class="error" hidden></p>
      <button type="submit">Submit</button>
    </form>

    <section>
      <h2>Submissions</h2>
      <ul id="submission-list"></ul>
    </section>
  </main>
  <script type="module" src="/app.js"></script>
</body>
</html>
`;

const PUBLIC_APP_JS = `const form = document.getElementById("intake-form");
const statusMsg = document.getElementById("status-msg");
const errorMsg = document.getElementById("error-msg");
const listEl = document.getElementById("submission-list");

function setError(message) {
  errorMsg.hidden = !message;
  errorMsg.textContent = message || "";
  if (message) statusMsg.textContent = "";
}

async function loadSubmissions() {
  const res = await fetch("/api/submissions");
  if (!res.ok) return;
  const rows = await res.json();
  listEl.replaceChildren();
  for (const row of rows) {
    const li = document.createElement("li");
    const fileNote = row.file ? \` (\${row.file.name})\` : "";
    li.textContent = \`\${row.fullName} — \${row.email}\${fileNote}\`;
    listEl.append(li);
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  setError("");
  const data = new FormData(form);
  const fullName = String(data.get("fullName") || "").trim();
  const email = String(data.get("email") || "").trim();
  if (fullName.length < 2) {
    setError("Full name must be at least 2 characters");
    return;
  }
  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) {
    setError("Enter a valid email address");
    return;
  }
  const res = await fetch("/api/submissions", { method: "POST", body: data });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const firstFieldError = body.errors ? Object.values(body.errors)[0] : null;
    setError(firstFieldError || body.error || "Submission failed");
    return;
  }
  statusMsg.textContent = "Submission saved";
  form.reset();
  await loadSubmissions();
});

void loadSubmissions();
`;

const SERVER_MJS = `import { createUploadApp } from "./src/app.mjs";

const port = Number(process.env.PORT) || 3000;
const dataDir = process.env.UPLOAD_DIR || "./data";
const { app } = createUploadApp(dataDir);

app.listen(port, "127.0.0.1", (error) => {
  if (error) throw error; // a port taken meanwhile is said, not swallowed
  console.log(\`doc-intake listening on http://127.0.0.1:\${port}\`);
});
`;

export const formUploadApp: BenchmarkApp = {
  id: "06-form-upload",
  name: "Form, Validation and File Upload App",
  projectKind: "web_saas",
  description: "Express + browser form app with client/server validation, bounded multipart upload outside public/, and persisted submissions.",
  deps: ["express"],
  baseFiles: {
    "README.md": "# Document Intake\n",
  },
  files: {
    "package.json": PACKAGE_JSON,
    ".env.example": "PORT=3000\nUPLOAD_DIR=./data\n",
    "src/validate.mjs": VALIDATE_MJS,
    "src/multipart.mjs": MULTIPART_MJS,
    "src/store.mjs": STORE_MJS,
    "src/app.mjs": APP_MJS,
    "public/index.html": INDEX_HTML,
    "public/app.js": PUBLIC_APP_JS,
    "server.mjs": SERVER_MJS,
  },
  features: [
    {
      id: "F-FormValidation",
      title: "Validate and submit intake form",
      requirements: [
        { id: "REQ-form-validate", title: "Validate form fields", text: "Reject invalid names, emails and disallowed file types." },
      ],
      journey: [
        { do: "goto", path: "/" },
        { do: "fill", target: "label=Full name", value: "Ada Lovelace" },
        { do: "fill", target: "label=Email", value: "ada@notes.local" },
        { do: "fill", target: "label=Notes", value: "First packet" },
        { do: "click", target: "role=button[name=Submit]" },
        { do: "expectText", text: "Ada Lovelace" },
        { do: "reload" },
        { do: "expectText", text: "Ada Lovelace" },
      ],
    },
    {
      id: "F-FileUpload",
      title: "Store uploaded attachments safely",
      requirements: [
        { id: "REQ-upload-safe", title: "Safe upload storage", text: "Enforce file size and extension limits and store uploads outside public/.", ruleId: "X-08" },
      ],
      journey: [
        { do: "request", method: "GET", path: "/api/submissions" },
        { do: "expectStatus", status: 200 },
        { do: "expectBody", contains: "[" },
      ],
    },
  ],
  tasks: [
    {
      id: "T-upload-validate",
      featureId: "F-FormValidation",
      title: "Implement validation, multipart parser and submission store",
      writeScope: ["src/validate.mjs", "src/multipart.mjs", "src/store.mjs"],
      touches: ["form_input", "file_upload"],
      exports: ["MAX_UPLOAD_BYTES", "sanitizeFilename", "validateSubmission", "parseMultipart", "createSubmissionStore"],
      requirementIds: ["REQ-form-validate", "REQ-upload-safe"],
      taskType: "leaf",
    },
    {
      id: "T-upload-ui",
      featureId: "F-FileUpload",
      title: "Build Express upload server and intake form UI",
      writeScope: ["package.json", ".env.example", "src/app.mjs", "public/index.html", "public/app.js", "server.mjs"],
      touches: ["route", "form_input", "file_upload", "interactive_ui"],
      exports: ["createUploadApp"],
      requirementIds: ["REQ-upload-safe"],
      dependsOn: ["T-upload-validate"],
      taskType: "feature_integration",
    },
  ],
  checks: [
    {
      id: "chk-upload-validate-visible",
      featureId: "F-FormValidation",
      requirementIds: ["REQ-form-validate"],
      visibility: "visible",
      kind: "unit",
      entryPoint: "src/validate.mjs",
      exportName: "validateSubmission",
      input: JSON.stringify([{ fullName: "Grace Hopper", email: "grace@navy.local", notes: "Hi" }]),
      expected: JSON.stringify({ ok: true, value: { fullName: "Grace Hopper", email: "grace@navy.local", notes: "Hi" } }),
      assertion: 'expect(validateSubmission({ fullName: "Grace Hopper", email: "grace@navy.local", notes: "Hi" }).ok).toBe(true)',
    },
    {
      id: "chk-upload-ext-sealed",
      featureId: "F-FileUpload",
      requirementIds: ["REQ-upload-safe"],
      visibility: "held_back",
      diversity: "negative",
      kind: "unit",
      entryPoint: "src/validate.mjs",
      exportName: "validateSubmission",
      input: JSON.stringify([{ fullName: "Grace Hopper", email: "grace@navy.local", notes: "", file: { filename: "payload.exe", size: 120 } }]),
      expected: JSON.stringify({ ok: false, errors: { file: "Only .txt, .pdf, and .png files are allowed" } }),
      assertion: 'expect(validateSubmission({ fullName: "Grace Hopper", email: "grace@navy.local", file: { filename: "payload.exe", size: 120 } }).ok).toBe(false)',
    },
    {
      id: "chk-upload-ui",
      featureId: "F-FormValidation",
      requirementIds: ["REQ-form-validate"],
      visibility: "visible",
      kind: "ui",
      entryPoint: "/ role=button[name=Submit]",
      input: "",
      expected: "Document Intake",
      assertion: 'expect(screen.getByRole("button", { name: "Submit" })).toBeVisible()',
      gate: "feature_journey",
      journeySteps: [
        { do: "goto", path: "/" },
        { do: "fill", target: "label=Full name", value: "Ada Lovelace" },
        { do: "fill", target: "label=Email", value: "ada@notes.local" },
        { do: "fill", target: "label=Notes", value: "First packet" },
        { do: "click", target: "role=button[name=Submit]" },
        { do: "expectText", text: "Ada Lovelace" },
        { do: "reload" },
        { do: "expectText", text: "Ada Lovelace" },
      ],
    },
    {
      id: "chk-upload-api-journey",
      featureId: "F-FileUpload",
      requirementIds: ["REQ-upload-safe"],
      visibility: "visible",
      kind: "api",
      entryPoint: "src/validate.mjs",
      exportName: "sanitizeFilename",
      input: JSON.stringify(["../../secret.txt"]),
      expected: JSON.stringify("secret.txt"),
      assertion: 'expect(sanitizeFilename("../../secret.txt")).toBe("secret.txt")',
      gate: "feature_journey",
      journeySteps: [
        { do: "request", method: "GET", path: "/api/submissions" },
        { do: "expectStatus", status: 200 },
        { do: "expectBody", contains: "[" },
      ],
    },
  ],
};
