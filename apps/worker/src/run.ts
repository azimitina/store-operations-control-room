import type { Db } from "@storeops/db";
import type { BasedOn } from "@storeops/shared";

// What one run of the agent carries with it
export type Run = {
  db: Db;
  problemId: string;
  offlineStoreId: string;
  // Every row that Claude was shown, with its version
  seen: Map<string, BasedOn[number]>;
  // Filled in when Claude proposes something
  proposalId?: string;
};

// A mistake that Claude can fix by itself, such as a store code that doesn't exist
export class ToolError extends Error {}

export const stockKey = (storeId: string, productId: string) => `${storeId}/${productId}`;
