export const neon = {
  NEON_PROJECT_ID: "calm-meadow-12345678",
  NEON_DEVELOPMENT_BRANCH_ID: "br-still-pond-a1b2c3d4",
  NEON_DEVELOPMENT_ENDPOINT_ID: "ep-still-pond-a1b2c3d4",
  NEON_PRODUCTION_BRANCH_ID: "br-tall-pine-a1b2c3d4",
};
export const developmentHost =
  "ep-still-pond-a1b2c3d4.c-6.us-east-2.aws.neon.tech";
export const host = "ep-quiet-lake-a1b2c3d4.c-6.us-east-2.aws.neon.tech";
export const pooledHost =
  "ep-quiet-lake-a1b2c3d4-pooler.c-6.us-east-2.aws.neon.tech";
export const child = {
  projectId: neon.NEON_PROJECT_ID,
  hosts: [host, pooledHost],
  branchId: "br-child-a1b2c3d4",
  branchName: "dev-worktree-db",
  parentId: neon.NEON_DEVELOPMENT_BRANCH_ID,
};
