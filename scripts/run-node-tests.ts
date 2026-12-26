import { run, withTestPostgres } from "../src/server/dev/test-postgres";

export async function runNodeTests(
  usage: string,
  suite: (
    args: string[],
    databaseUrl: string,
  ) => {
    args: string[];
    env: Record<string, string>;
  },
) {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage);
    return;
  }
  process.env.CAISHEN_TEST_POSTGRES = "1";
  try {
    process.exitCode = await withTestPostgres((url) => {
      const test = suite(args, url);
      return run(
        process.execPath,
        [
          "--import",
          "tsx",
          "--import",
          "./tests/change-set-oracle.ts",
          ...test.args,
        ],
        { SKIP_ENV_VALIDATION: "1", ...test.env },
      );
    });
  } catch (failure) {
    console.error(failure instanceof Error ? failure.message : failure);
    process.exitCode = 1;
  }
}
