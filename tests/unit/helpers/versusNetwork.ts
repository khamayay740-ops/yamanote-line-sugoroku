import { readFileSync } from "node:fs";
import { loadRailwayData } from "../../../src/data/loaders";
import { networkFromData } from "../../../src/features/game/networkFromData";

/** The published railway data, as both players' browsers load it. */
export async function loadRealNetwork() {
  const data = await loadRailwayData("", async (file) => JSON.parse(readFileSync(`public/data/${file}`, "utf8")));
  const result = networkFromData(data);
  if (!result.ok) throw new Error(result.reason);
  return result.network;
}
