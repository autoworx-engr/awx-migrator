import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { autoMap } from "@/lib/automap";
import { planTabs } from "@/lib/bulk/plan";
import { db } from "@/lib/db";
import { rollbackRun } from "@/lib/engine/rollback";
import { runImport } from "@/lib/engine/run";
import type { DuplicateStrategy, IndexedRow, MappedRow } from "@/lib/types";
import { inventoryFields, inventoryValidateRow } from "./fields/inventory";

const COMPANY = 1;
const P = `Inv ${Date.now()}`;
const rows = (...data: MappedRow[]): IndexedRow[] => data.map((d, index) => ({ index, data: d }));

let dir: string | undefined;
async function run(strategy: DuplicateStrategy, data: IndexedRow[], dryRun = false) {
  dir ??= process.env.MIGRATOR_DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "awx-inv-"));
  return runImport({ entity: "inventory", companyId: COMPANY, strategy, policy: "skip-bad-rows", dryRun, rows: data, fileName: "test" });
}
const mine = () => db.inventoryProduct.findMany({ where: { companyId: COMPANY, name: { startsWith: P } }, orderBy: { id: "asc" } });

after(async () => {
  await db.$disconnect();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test("inventory: validation", () => {
  const at = (row: MappedRow) => inventoryValidateRow(row).map((e) => `${e.field}:${e.severity}`);
  assert.deepEqual(at({ name: "Speaker", sell: 5, quantity: 0 }), []);
  assert.deepEqual(at({ name: "Speaker", sell: 5, quantity: -1 }), ["quantity:error"]);
  assert.deepEqual(at({ name: "AB", sell: null }), ["name:warning", "sell:warning"]);
});

test("inventory: a materials export maps, and Discount is never read as stock", () => {
  const src = (headers: string[], field: string) => autoMap(headers, inventoryFields).find((m) => m.field === field)?.source ?? null;
  const headers = ["Legacy ID", "Name", "Vendor", "Category", "Notes", "Quantity", "Cost", "Sell Price", "Discount", "Tags"];
  assert.deepEqual(
    ["legacyId", "name", "vendor", "category", "notes", "quantity", "cost", "sell", "tags"].map((f) => src(headers, f)),
    headers.filter((h) => h !== "Discount"),
  );
  assert.equal(src(["Name", "Discount", "Sell Price"], "quantity"), null);
  assert.equal(src([...headers, "Type"], "type"), "Type");
  const plan = planTabs(["Inventory", "Materials"].map((name) => ({ name, headers: ["Name"], rows: [{ Name: "x" }] })));
  assert.deepEqual(plan.map((s) => s.entity), ["inventory", "materials"]);
});

test("inventory: create, history, dry run, skip, update and rollback", async () => {
  const data = rows(
    { legacyId: `${P}-1`, name: `${P} Speaker`, vendor: `${P} Vendor`, category: `${P} Cat`, quantity: 10, cost: 40, sell: 89.99, notes: "6.5 inch", tags: "audio, oem" },
    { legacyId: `${P}-2`, name: `${P} Gloves`, type: "Supply" },
    { legacyId: `${P}-3`, name: `${P} SPEAKER`, sell: 1 },
  );
  const dry = await run("skip", data, true);
  assert.deepEqual(dry.counts, { created: 2, updated: 0, skipped: 1, error: 0 });
  assert.equal((await mine()).length, 0, "dry run writes nothing");

  const first = await run("skip", data);
  assert.deepEqual(first.counts, { created: 2, updated: 0, skipped: 1, error: 0 }, JSON.stringify(first.results));
  const [speaker, gloves] = await db.inventoryProduct.findMany({
    where: { companyId: COMPANY, name: { startsWith: P } },
    include: { InventoryProductHistory: true, tags: true, vendor: true },
    orderBy: { id: "asc" },
  });
  assert.equal(speaker.type, "Product");
  assert.equal(speaker.price?.toString(), "40");
  assert.equal(speaker.sellPrice?.toString(), "89.99");
  assert.equal(speaker.description, "6.5 inch");
  assert.equal(speaker.unit, "pc");
  assert.equal(speaker.tags.length, 2);
  assert.equal(speaker.vendor?.companyName, `${P} Vendor`);
  assert.equal(speaker.InventoryProductHistory.length, 1);
  const [h] = speaker.InventoryProductHistory;
  assert.deepEqual([h.type, h.quantity.toString(), h.price?.toString(), h.vendorId], ["Purchase", "10", "40", speaker.vendorId]);
  assert.equal(gloves.type, "Supply");
  assert.equal(gloves.quantity?.toString(), "0", "no quantity means no stock");
  assert.equal(gloves.InventoryProductHistory.length, 0);

  const again = await run("skip", data);
  assert.equal(again.counts.skipped, 3);

  const upd = await run("update", rows({ name: `${P} speaker`, sell: 99, quantity: 500 }));
  assert.equal(upd.counts.updated, 1);
  const after = (await mine())[0];
  assert.equal(after.sellPrice?.toString(), "99");
  assert.equal(after.quantity?.toString(), "10", "update leaves stock alone");
  assert.equal(after.price?.toString(), "40", "empty cells keep the old value");

  for (const r of [upd, again, first]) {
    const back = await rollbackRun(r.runId!);
    assert.ok(back.ok, back.error);
    if (r === upd) assert.equal((await mine())[0].sellPrice?.toString(), "89.99");
  }
  assert.equal((await mine()).length, 0);
  assert.equal(await db.vendor.count({ where: { companyName: `${P} Vendor` } }), 0);
});

test("inventory: a name used by a supply does not block the product", async () => {
  const r = await run("skip", rows({ name: `${P} Tape`, type: "Supply" }, { name: `${P} Tape` }, { name: `${P} Bad`, type: "Tire" }));
  assert.deepEqual(r.counts, { created: 2, updated: 0, skipped: 0, error: 1 });
  assert.ok((await rollbackRun(r.runId!)).ok);
});
