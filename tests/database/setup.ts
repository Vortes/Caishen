// Loaded into each database test file's process before the file itself (see
// scripts/test-database.ts). Gives the file a database of its own, copied
// from the migrated template, and points the process at it. Files run in
// parallel, and code that reads every household or every bank connection
// sees only what its own file stored.
import { basename } from "node:path";
import { PrismaClient } from "../../src/generated/prisma";

const templateUrl = process.env.TEST_DATABASE_TEMPLATE_URL;
if (!templateUrl)
  throw new Error(
    "Database tests need the Postgres that `npm run test:db` starts; run them through it.",
  );

const template = new URL(templateUrl).pathname.slice(1);
const file = basename(process.argv[1] ?? "tests", ".test.ts")
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, "_");
const database = `${file}_${process.pid}`;
const urlOf = (name: string) => {
  const url = new URL(templateUrl);
  url.pathname = `/${name}`;
  return url.href;
};

// Postgres copies a template only while nothing is connected to it, so the
// copy is asked for from the server's maintenance database.
const server = new PrismaClient({ datasourceUrl: urlOf("postgres") });
try {
  await server.$executeRawUnsafe(
    `CREATE DATABASE "${database}" TEMPLATE "${template}"`,
  );
} finally {
  await server.$disconnect();
}

process.env.DATABASE_URL = urlOf(database);
process.env.DATABASE_URL_UNPOOLED = urlOf(database);
