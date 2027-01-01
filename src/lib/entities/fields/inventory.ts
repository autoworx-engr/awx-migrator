import type { CellError, EntityKey, FieldDef, MappedRow } from "@/lib/types";
import { materialsFields } from "./materials";

export const inventoryInfo = {
  key: "inventory" as const,
  label: "Inventory products",
  description: "Parts and supplies shown on the Inventory page. Products are also what the estimate Materials/Parts picker lists.",
  dependsOn: ["vendors"] as EntityKey[],
  legacyKey: "legacyId",
  matchHint: "Existing inventory item of the same type with the same name (case-insensitive), or a previously imported legacy id.",
};

/** Same columns as the materials import, so one parts export fits both. */
const material = (key: string, over: Partial<FieldDef> = {}): FieldDef => ({
  ...materialsFields.find((f) => f.key === key)!,
  ...over,
});

export const inventoryFields: FieldDef[] = [
  material("legacyId", { description: "Part id in your current data." }),
  material("name", { description: "Product / part name." }),
  {
    key: "type",
    label: "Type",
    type: "enum",
    enumValues: ["Product", "Supply"],
    description: "Product (sold on estimates) or Supply (used up by the shop, not offered on estimates). Defaults to Product.",
    aliases: ["inventory type", "product type", "item type"],
    example: "Product",
  },
  material("vendor"),
  // "type" belongs to the field above here
  material("category", { aliases: ["category name", "part category", "group", "part type"] }),
  material("notes", { max: 1000, description: "Description (max 1000 characters)." }),
  material("quantity", {
    description: "Stock on hand. Defaults to 0. Only used for new items; an update never changes existing stock.",
    // no bare "count": it is contained in "Discount", which would then be read as stock
    aliases: ["qty", "quantity on hand", "qty on hand", "on hand", "in stock", "stock", "units"],
    example: "10",
  }),
  material("cost", { description: "Unit purchase cost. Defaults to 0." }),
  material("sell", { maxValue: 99999999.99, description: "Unit sell price, prefilled on estimates." }),
  {
    key: "unit",
    label: "Unit",
    type: "string",
    max: 10,
    description: "Unit of measure (max 10 characters). Defaults to pc.",
    aliases: ["uom", "unit of measure"],
    example: "pc",
  },
  {
    key: "lot",
    label: "Lot",
    type: "string",
    max: 50,
    description: "Lot / SKU (max 50 characters). On update, write (clear) to empty it.",
    aliases: ["lot number", "lot #", "lot/sku"],
  },
  {
    key: "lowInventoryAlert",
    label: "Low stock alert",
    type: "int",
    maxValue: 10000,
    description: "Alert when stock falls to this quantity.",
    aliases: ["low inventory alert", "reorder level", "reorder point", "min stock", "minimum stock"],
  },
  material("tags"),
];

const n = (v: MappedRow[string]) => (v === null || v === undefined || v === "" ? null : Number(v));

export function inventoryValidateRow(row: MappedRow): Omit<CellError, "row">[] {
  const errors: Omit<CellError, "row">[] = [];
  for (const f of ["quantity", "cost", "sell", "lowInventoryAlert"]) {
    const v = n(row[f]);
    if (v !== null && v < 0) errors.push({ field: f, message: "Must not be negative", severity: "error" });
  }
  const name = String(row.name ?? "").trim();
  if (name && (name.length < 3 || name.length > 100))
    errors.push({ field: "name", message: "Platform expects 3 to 100 characters; it will ask for a new name when this item is edited", severity: "warning" });
  if (n(row.sell) === null) errors.push({ field: "sell", message: "No sell price; estimates will show 0", severity: "warning" });
  return errors;
}
