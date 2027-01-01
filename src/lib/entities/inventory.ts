import type { InventoryProduct, InventoryProductType, Prisma } from "@prisma/client";
import { RowError, type EntityDef, type ImportContext, type IndexedRow, type RowResult } from "@/lib/types";
import { inventoryFields, inventoryInfo, inventoryValidateRow } from "./fields/inventory";
import { linkTags } from "./labor";
import { findOrCreateCategory, findOrCreateVendor } from "./lookups";
import { cellNum, cellStr } from "./services";

/** Written in the lot cell to empty it; a blank cell keeps the old value on update. */
const CLEAR = "(clear)";

const nameKey = (type: InventoryProductType, name: string) => `${type}\u0000${name.trim().toLowerCase()}`;

function cellType({ data, index }: IndexedRow): InventoryProductType | null {
  const s = cellStr(data, "type");
  if (s === null) return null;
  const t = (["Product", "Supply"] as const).find((v) => v.toLowerCase() === s.toLowerCase());
  if (!t) throw new RowError(index, `"${s}" is not Product or Supply`, "type");
  return t;
}

/**
 * Catalogs run to thousands of rows and a batch must finish within the transaction timeout on a remote database,
 * so the company's items are read once per batch and opening stock is written in one statement: one write per row.
 */
async function importInventory(ctx: ImportContext, rows: IndexedRow[]): Promise<RowResult[]> {
  const byId = new Map<number, InventoryProduct>();
  const byName = new Map<string, number>();
  const remember = (p: InventoryProduct) => {
    byId.set(p.id, p);
    const k = nameKey(p.type, p.name);
    if (!byName.has(k)) byName.set(k, p.id);
  };
  if (ctx.strategy !== "create") {
    const all = await ctx.tx.inventoryProduct.findMany({ where: { companyId: ctx.companyId }, orderBy: { id: "asc" } });
    all.forEach(remember);
  }

  const results: RowResult[] = [];
  const opening: Prisma.InventoryProductHistoryCreateManyInput[] = [];
  for (const row of rows) {
    const { data, index } = row;
    const name = cellStr(data, "name");
    if (!name) throw new RowError(index, "Name is required", "name");
    const legacyId = cellStr(data, "legacyId");
    const type = cellType(row);

    let existing: InventoryProduct | undefined;
    if (ctx.strategy !== "create") {
      const mapped = legacyId ? ctx.idMap.get("inventory", legacyId) : undefined;
      existing = byId.get(Number(mapped)) ?? byId.get(byName.get(nameKey(type ?? "Product", name)) ?? NaN);
    }
    if (existing && ctx.strategy === "skip") {
      if (legacyId) ctx.idMap.set("inventory", legacyId, existing.id);
      results.push({ index, status: "skipped", id: existing.id, message: `Matched existing #${existing.id}` });
      continue;
    }

    const lot = cellStr(data, "lot");
    const clearLot = lot?.toLowerCase() === CLEAR;
    const fields = {
      name,
      type,
      vendorId: await findOrCreateVendor(ctx, cellStr(data, "vendor")),
      categoryId: await findOrCreateCategory(ctx, cellStr(data, "category")),
      description: cellStr(data, "notes"),
      price: cellNum(data, "cost", index),
      sellPrice: cellNum(data, "sell", index),
      unit: cellStr(data, "unit"),
      lot: clearLot ? null : lot,
      lowInventoryAlert: cellNum(data, "lowInventoryAlert", index),
    };
    let saved: InventoryProduct;
    if (existing) {
      // Stock is left alone: changing it without a purchase/sale record would break the item's history.
      const before = existing as unknown as Record<string, unknown>;
      const patch = Object.fromEntries(Object.entries(fields).filter(([k, v]) => v !== null || (k === "lot" && clearLot))) as Prisma.InventoryProductUncheckedUpdateInput;
      ctx.journal.updated("InventoryProduct", existing.id, Object.fromEntries(Object.keys(patch).map((k) => [k, before[k]])));
      saved = await ctx.tx.inventoryProduct.update({ where: { id: existing.id }, data: patch });
    } else {
      const quantity = cellNum(data, "quantity", index) ?? 0;
      saved = await ctx.tx.inventoryProduct.create({
        data: {
          ...fields,
          type: type ?? "Product",
          price: fields.price ?? 0,
          unit: fields.unit ?? "pc",
          quantity,
          companyId: ctx.companyId,
        },
      });
      ctx.journal.created("InventoryProduct", saved.id);
      await linkTags(ctx, row, (tagIds) =>
        ctx.tx.inventoryProductTag.createMany({ data: tagIds.map((tagId) => ({ inventoryId: saved.id, tagId })) }),
      );
      // The platform records opening stock as a purchase; do the same.
      if (quantity > 0)
        opening.push({ companyId: ctx.companyId, productId: saved.id, quantity, type: "Purchase", price: saved.price, vendorId: saved.vendorId });
    }
    remember(saved);
    if (legacyId) ctx.idMap.set("inventory", legacyId, saved.id);
    results.push({ index, status: existing ? "updated" : "created", id: saved.id });
  }

  if (opening.length) {
    const history = await ctx.tx.inventoryProductHistory.createManyAndReturn({ data: opening, select: { id: true } });
    for (const h of history) ctx.journal.created("InventoryProductHistory", h.id);
  }
  return results;
}

export const inventoryEntity: EntityDef = {
  ...inventoryInfo,
  fields: inventoryFields,
  validateRow: inventoryValidateRow,
  importBatch: importInventory,
};
