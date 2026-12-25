// covers: AREA-AUDIT — a journey's relative dates are those of the day it runs, sent and looked for alike
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { runJourneys } from "../../src/execution/journey-check.js";

// Echoes a booking, and refuses a day that is past on the day the test says it is.
const SERVER = `import http from "node:http";
http.createServer((req, res) => {
  if (req.method !== "POST") return res.end("<p>up</p>");
  let sent = "";
  req.on("data", (part) => { sent += part; });
  req.on("end", () => { const at = JSON.parse(sent || "{}").at ?? ""; res.statusCode = at >= "2027-03-01" ? 201 : 400; res.end(sent); });
}).listen(Number(process.env.PORT), "127.0.0.1");
`;

it("counts {{today+2}} from the day of the run", async () => {
  const checkout = tempDir("ef-dates");
  fs.writeFileSync(path.join(checkout, "package.json"), JSON.stringify({ type: "module", scripts: { start: "node server.mjs" } }));
  fs.writeFileSync(path.join(checkout, "server.mjs"), SERVER);
  const [result] = await runJourneys({
    journeys: [
      {
        featureId: "F-book",
        title: "Book",
        steps: [
          { do: "request", method: "POST", path: "/api/book", body: '{"at":"{{today+2}}T10:00"}' },
          { do: "expectStatus", status: 201 },
          { do: "expectBody", contains: "2027-03-01T10:00" },
          { do: "expectBody", contains: "{{today+2}}" },
          { do: "request", method: "POST", path: "/api/book", body: '{"at":"{{today-1}}"}' },
          { do: "expectStatus", status: 400 },
        ],
      },
    ],
    checkoutPath: checkout,
    stateDir: tempDir("ef-dates-state"),
    now: new Date(2027, 1, 27, 23, 59).getTime(),
  });
  expect([result!.status, result!.detail]).toEqual(["passed", ""]);
}, 120_000);
