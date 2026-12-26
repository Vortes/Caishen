import { z } from "zod";

export const budgetName = z.string().trim().min(1).max(120);
export const budgetTimezone = z.string().max(100);
export const starterCategory = z.object({
  name: z.string().trim().min(1).max(120),
  group: z.string().max(120),
});
export const starterCategoryLimit = 500;
