import { inventoryRoutes } from "./inventory.js";
import { connectivityRoutes } from "./connectivity.js";
import { reportsRoutes } from "./reports.js";

export const plantRoutes = [...inventoryRoutes, ...connectivityRoutes, ...reportsRoutes];
