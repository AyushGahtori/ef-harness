// covers: AREA-AUDIT — a page nothing leads to is named; a page with a link, a menu entry or a redirect is not
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { pagesNobodyFinds } from "../../src/execution/page-links.js";

const made: string[] = [];
const app = (files: Record<string, string>): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-links-"));
  made.push(root);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
};
afterAll(() => made.forEach((root) => fs.rmSync(root, { recursive: true, force: true })));

it("names the order page of a shop whose front page does not mention it", () => {
  const root = app({
    "src/App.tsx": `const pages = { "/": () => <Shop />, "/order": () => <Order />, "/owner/sign-in": () => <SignIn />, "/owner/orders": () => <Orders /> };`,
    "src/orders.tsx": `if (status === 401) window.location.assign('/owner/sign-in');`,
    "src/sign-in.tsx": `<a href="/owner/orders">Orders</a>`,
    "e2e/journey.spec.ts": `await page.goto("/order"); const href = { href: "/order" };`,
  });
  expect(pagesNobodyFinds(root, ["/", "/order", "/owner/sign-in", "/owner/orders", "/reset-password"])).toEqual(["/order"]);
});

it("accepts a menu drawn from a list, a router link and a hash address", () => {
  const menu = app({ "src/App.tsx": `const routes = { "/order": Order }; const menu = [{ path: "/order", label: "Order" }]; menu.map((item) => <a href={item.path}>{item.label}</a>);` });
  expect(pagesNobodyFinds(menu, ["/order"])).toEqual([]);
  const router = app({ "src/App.tsx": `<Link to="/order?new=1">Order</Link>; <Route path="/about" />; <a href="#/help">Help</a>` });
  expect(pagesNobodyFinds(router, ["/order", "/about", "/#/help"])).toEqual(["/about"]);
});

it("accepts one mention in code whose links are computed, outside the page itself and the page table", () => {
  const code: Record<string, string> = {
    ternary: 'export const N = ({ u }) => <a href={u ? "/order" : "/login"}>Go</a>;',
    tuple: 'export const N = () => <>{[["/order", "Order"]].map(([to, label]) => <a key={to} href={to}>{label}</a>)}</>;',
    pushState: 'export const go = () => history.pushState(null, "", "/order");',
    constant: 'const R = { order: "/order" }; export const N = () => <a href={R.order}>Order</a>;',
  };
  for (const [name, text] of Object.entries(code)) expect(pagesNobodyFinds(app({ "src/Nav.tsx": text }), ["/order"]), name).toEqual([]);
});

it("still names a page whose only mentions are its own file and the page table", () => {
  const root = app({
    "src/App.tsx": `const pages = { "/": Shop, "/order": Order }; <Route path="/order" element={<Order />} />; app.get("/order", page); if (location.pathname === "/order") draw();`,
    "src/pages/order.tsx": `const here = "/order";`,
    "src/Menu.tsx": `menu.map((item) => <a href={item.path}>{item.label}</a>);`,
  });
  expect(pagesNobodyFinds(root, ["/order"])).toEqual(["/order"]);
});
