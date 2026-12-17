import { backboneRoutes } from "./inventory.js";
import { monitoringRoutes } from "./monitoring.js";

export const backboneRoutesList = [...backboneRoutes, ...monitoringRoutes];
