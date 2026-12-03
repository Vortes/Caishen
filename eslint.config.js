import { fixupConfigRules } from "@eslint/compat";
import { FlatCompat } from "@eslint/eslintrc";
import tseslint from "typescript-eslint";

const compat = new FlatCompat({
  baseDirectory: import.meta.dirname,
});

// Household rows and operations are read and written only through the
// data-access layer in src/server/storage (ADR 0006), which leaves out
// deleted rows and writes change sets with the household revision.
const rowModels = [
  "Member",
  "BudgetSettings",
  "Account",
  "CategoryGroup",
  "Category",
  "Target",
  "Assignment",
  "ExpectedIncome",
  "Transaction",
  "TransactionShare",
  "TransactionHistory",
  "Loan",
  "LoanRate",
  "LoanPayment",
  "Reimbursement",
  "ReimbursementReceipt",
  "Rule",
  "BankImport",
  "SharedCategory",
  "Obligation",
  "Settlement",
  "SettlementAllocation",
  "PartnerFact",
  "Operation",
];
const rowAccessors = new Set(
  rowModels.map((model) => model.charAt(0).toLowerCase() + model.slice(1)),
);
const rowTableInSql = new RegExp(`"(${rowModels.join("|")})"`);
/** @type {import("eslint").Rule.RuleModule} */
const rowAccess = {
  meta: {
    type: "problem",
    messages: {
      model:
        "Read and write {{name}} through src/server/storage, never with Prisma directly (ADR 0006).",
      sql: "Read and write household rows through src/server/storage, never with raw SQL (ADR 0006).",
    },
    schema: [],
  },
  create(context) {
    const services = context.sourceCode.parserServices;
    const checker = services.program.getTypeChecker();
    /** @param {import("estree").Node} node */
    const isPrismaClient = (node) =>
      checker
        .getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(node))
        .getProperty("$queryRaw") !== undefined;
    /** @param {import("estree").Node} node */
    const sqlText = (node) =>
      node.type === "TemplateLiteral"
        ? node.quasis.map((quasi) => quasi.value.raw).join("")
        : node.type === "Literal" && typeof node.value === "string"
          ? node.value
          : "";
    return {
      MemberExpression(node) {
        const name =
          node.property.type === "Identifier" && !node.computed
            ? node.property.name
            : node.property.type === "Literal" &&
                typeof node.property.value === "string"
              ? node.property.value
              : "";
        if (rowAccessors.has(name) && isPrismaClient(node.object))
          context.report({ node, messageId: "model", data: { name } });
      },
      TaggedTemplateExpression(node) {
        if (rowTableInSql.test(sqlText(node.quasi)))
          context.report({ node, messageId: "sql" });
      },
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee.type === "MemberExpression" &&
          callee.property.type === "Identifier" &&
          /^\$(query|execute)Raw/.test(callee.property.name) &&
          node.arguments.some((argument) =>
            rowTableInSql.test(sqlText(argument)),
          )
        )
          context.report({ node, messageId: "sql" });
      },
    };
  },
};

// Every test runs (docs/agents/testing.md): a focused test silently stops
// the rest of its file, and a skipped one stops checking.
const stopsATest = /^(only|skip|todo|fixme)$/;
/** @param {import("estree").Node} node a property name or an object key */
const nameOf = (node, computed = false) =>
  node.type === "Identifier" && !computed
    ? node.name
    : node.type === "Literal" && typeof node.value === "string"
      ? node.value
      : "";
/** @type {import("eslint").Rule.RuleModule} */
const everyTestRuns = {
  meta: {
    type: "problem",
    messages: {
      stopped:
        "Every test runs: a focused test silently stops the rest of its file, and a skipped one stops checking. Fix the test or delete it.",
    },
    schema: [],
  },
  create(context) {
    return {
      // test.skip(...), test.only.each(rows)(...), t.todo(): the modifier
      // anywhere in a chain that is called. Reading options.skip is not one.
      MemberExpression(node) {
        if (!stopsATest.test(nameOf(node.property, node.computed))) return;
        let chain = node;
        while (
          chain.parent.type === "MemberExpression" &&
          chain.parent.object === chain
        )
          chain = chain.parent;
        const use = chain.parent;
        if (
          (use.type === "CallExpression" && use.callee === chain) ||
          (use.type === "TaggedTemplateExpression" && use.tag === chain)
        )
          context.report({ node, messageId: "stopped" });
      },
      // test("name", { skip: true }, ...)
      Property(node) {
        const options = node.parent;
        const call = options.parent;
        if (
          !stopsATest.test(nameOf(node.key, node.computed)) ||
          options.type !== "ObjectExpression" ||
          call?.type !== "CallExpression" ||
          !call.arguments.includes(options)
        )
          return;
        let root = call.callee;
        while (
          root.type === "MemberExpression" ||
          root.type === "CallExpression"
        )
          root = root.type === "MemberExpression" ? root.object : root.callee;
        if (
          root.type === "Identifier" &&
          /^(test|it|describe)$/.test(root.name)
        )
          context.report({ node, messageId: "stopped" });
      },
    };
  },
};

// One plugin object: ESLint refuses two under the same name.
const caishen = {
  rules: { "row-access": rowAccess, "every-test-runs": everyTestRuns },
};

export default tseslint.config(
  {
    ignores: [".next", "src/generated", "next-env.d.ts"],
  },
  ...fixupConfigRules(compat.extends("next/core-web-vitals")),
  {
    files: ["**/*.ts", "**/*.tsx"],
    extends: [
      ...tseslint.configs.recommended,
      ...tseslint.configs.recommendedTypeChecked,
      ...tseslint.configs.stylisticTypeChecked,
    ],
    rules: {
      "@typescript-eslint/array-type": "off",
      "@typescript-eslint/consistent-type-definitions": "off",
      "@typescript-eslint/consistent-type-imports": [
        "warn",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],
    },
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    ignores: ["src/server/storage/**"],
    plugins: { caishen },
    rules: { "caishen/row-access": "error" },
  },
  {
    // What keeps the tests honest (docs/agents/testing.md): every test
    // runs, and none passes or fails by how fast the machine is.
    files: ["tests/**/*.ts", "tests/**/*.tsx"],
    plugins: { caishen },
    rules: {
      "caishen/every-test-runs": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector:
            ":matches(NewExpression[callee.name='Promise'] CallExpression[callee.name='setTimeout'], CallExpression[callee.property.name='waitForTimeout'], AwaitExpression > CallExpression[callee.name=/^(setTimeout|sleep)$/])",
          message:
            "Tests don't wait on the real clock. Wait for the thing itself, or move the page's timers with controlClock() and pass() from tests/components/clock.ts.",
        },
      ],
    },
  },
  {
    linterOptions: {
      reportUnusedDisableDirectives: true,
    },
    languageOptions: {
      parserOptions: {
        projectService: true,
      },
    },
  },
);
