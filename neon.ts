import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  auth: false,
  // Run `neon checkout <name>` to create a new branch with these settings.
  branch: ({ isDefault, exists }) =>
    !isDefault && !exists ? { ttl: "7d" } : {},
});
