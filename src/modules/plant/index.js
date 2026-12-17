import { inventoryRoutes } from "./inventory.js";
import { connectivityRoutes } from "./connectivity.js";

export const plantRoutes = [...inventoryRoutes, ...connectivityRoutes];
