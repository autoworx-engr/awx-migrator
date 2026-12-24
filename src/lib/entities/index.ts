import type { EntityDef, EntityKey } from "@/lib/types";
import { vendorsEntity } from "./vendors";
import { clientsEntity } from "./clients";
import { vehiclesEntity } from "./vehicles";
import { leadsEntity } from "./leads";
import { servicesEntity } from "./services";
import { laborEntity } from "./labor";
import { materialsEntity } from "./materials";
import { inventoryEntity } from "./inventory";
import { invoicesEntity } from "./invoices";
import { paymentsEntity } from "./payments";

export const ENTITIES: Record<EntityKey, EntityDef> = {
  vendors: vendorsEntity,
  clients: clientsEntity,
  vehicles: vehiclesEntity,
  leads: leadsEntity,
  services: servicesEntity,
  labor: laborEntity,
  materials: materialsEntity,
  inventory: inventoryEntity,
  invoices: invoicesEntity,
  payments: paymentsEntity,
};
