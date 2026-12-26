export async function runNodeTests(
  usage: string,
  suite: (
    args: string[],
    databaseUrl: string,
  ) => {
    args: string[];
    env: Record<string, string>;
  },
  requiredEnv: string[] = [],
) {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage);
    return;
  }
  try {
    const missing = requiredEnv.filter((name) => !process.env[name]);
    if (missing.length)
      throw new Error(`Configure repository secrets: ${missing.join(", ")}`);
    const { run, withTestPostgres } =
      await import("../src/server/dev/test-postgres");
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
