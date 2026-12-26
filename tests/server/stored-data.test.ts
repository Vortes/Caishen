import {
  bankOpeningSnapshotSchema,
  bankAccountRowSchema,
  bankAccountLinkRowSchema,
} from "../../src/server/services/bank-account-rows";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { type ZodTypeAny } from "zod";
import { Prisma } from "../../src/generated/prisma";
import { rowDataSchemas } from "../../src/domain/row-schemas";
import {
  counterpartyShareSchema,
  rememberedShareSchema,
  transactionHistorySchema,
} from "../../src/domain/engine";
import { partnerEntryObject } from "../../src/domain/partner-ledger";
import { partnerSettlementSchema } from "../../src/domain/partner-settlements";
import { tableNames } from "../../src/domain/rows";
import {
  reconciliationResultSchema,
  savedEvidenceSchema,
} from "../../src/server/storage/review-evidence";
import { plaidLinkMetadataSchema } from "../../src/lib/plaid-link-metadata";
import { bankConnectionStatusSchema } from "../../src/server/services/bank-connection-status";
import { assistantAccessSchema } from "../../src/server/services/connected-assistants";
import { bankMappingsSchema } from "../../src/server/services/bank-account-setup";
import { bankImportColumnSchemas } from "../../src/server/services/bank-import-rows";
import { connectionColumnSchema } from "../../src/server/services/banks";
import { bankProviderEventDetailSchema } from "../../src/server/services/bank-provider-events";
import { dailyDeliveryPayloadSchema } from "../../src/server/services/daily-delivery";
import { signatureSchema } from "../../src/server/services/partner-invites";
import {
  changeSetSchema,
  operationCommandSchema,
} from "../../src/server/storage/rows";

// Compare readers with the committed contracts and literal samples. ADR 0008
// suspends ADR 0006's additive-only rule until the first production launch;
// removed shapes must be removed from these contracts and samples as well.
const jsonColumns: Record<string, ZodTypeAny> = {
  "BankAccountLink.openingSnapshot": bankOpeningSnapshotSchema,
  "BankConnection.imports": connectionColumnSchema,
  "BankConnection.accountMappings": bankMappingsSchema,
  "BankProviderEvent.detail": bankProviderEventDetailSchema.nullable(),
  "ReviewEvidence.evidence": savedEvidenceSchema,
  "ReviewEvidence.result": reconciliationResultSchema,
  "DailyDelivery.payload": dailyDeliveryPayloadSchema,
  "BankImport.record": bankImportColumnSchemas.record,
  "BankImport.resolved": bankImportColumnSchemas.resolved,
  "BankImport.reviews": bankImportColumnSchemas.reviews,
  "Operation.command": operationCommandSchema,
  "Operation.changeSet": changeSetSchema,
  "Transaction.counterpartyShare": counterpartyShareSchema.nullable(),
  "TransactionLine.counterpartyShare": counterpartyShareSchema.nullable(),
  "PayeeMemory.counterpartyShare": rememberedShareSchema.nullable(),
  "TransactionHistory.shareChanges": transactionHistorySchema.shape.shareChanges
    .unwrap()
    .nullable(),
  "PartnerEntry.history": partnerEntryObject.shape.history,
  "FormerPartnerEntry.history": partnerEntryObject.shape.history,
  "PartnerSettlement.history": partnerSettlementSchema.shape.history,
  "PartnerInvite.signature": signatureSchema.nullable(),
};
// Row tables store their data as columns: kinds and statuses are text, and
// their values may only grow like any stored enum.
const rowTables: Record<string, ZodTypeAny> = Object.fromEntries(
  tableNames.map((table) => [`rows.${table}`, rowDataSchemas[table]]),
);
// Shapes the browser sends that a deployed client may keep sending after the
// server changes: Plaid Link's completion metadata. Fields are added only.
const requestShapes: Record<string, ZodTypeAny> = {
  "PlaidLink.metadata": plaidLinkMetadataSchema,
};
const columns: Record<string, ZodTypeAny> = {
  ...jsonColumns,
  ...rowTables,
  ...requestShapes,
  "BankConnection.status": bankConnectionStatusSchema,
  "ConnectedAssistant.access": assistantAccessSchema,
  BankAccount: bankAccountRowSchema,
  BankAccountLink: bankAccountLinkRowSchema,
};

const directory = new URL("../stored-data/", import.meta.url);
type Contract = {
  fields: string[];
  optional: string[];
  nullable: string[];
  values: Record<string, (string | number | boolean | null)[]>;
};
const contracts = JSON.parse(
  readFileSync(new URL("contracts.json", directory), "utf8"),
) as Record<string, Contract[]>;
type RecordValue = Record<string, unknown>;
function locations(value: unknown, path: string): string[][] {
  const parts = path
    ? path.replaceAll("[]", ".*").replace(/^\./, "").split(".")
    : [];
  function visit(
    current: unknown,
    remaining: string[],
    at: string[],
  ): string[][] {
    if (!remaining.length) return [at];
    if (current === null || typeof current !== "object") return [];
    const [key, ...rest] = remaining;
    const record = current as RecordValue;
    return (
      key === "*"
        ? Object.keys(record)
        : key !== undefined && key in record
          ? [key]
          : []
    ).flatMap((field) => visit(record[field], rest, [...at, field]));
  }
  return visit(value, parts, []);
}
function readAt(value: unknown, path: string[]): unknown {
  return path.reduce<unknown>(
    (current, key) =>
      current !== null && typeof current === "object"
        ? (current as RecordValue)[key]
        : undefined,
    value,
  );
}
function assertRetained(saved: unknown, loaded: unknown, at: string) {
  if (saved === null || typeof saved !== "object") {
    assert.deepEqual(
      loaded,
      saved,
      `${at}: changed or discarded a saved value`,
    );
    return;
  }
  assert.ok(
    loaded !== null && typeof loaded === "object",
    `${at}: discarded a saved record`,
  );
  if (Array.isArray(saved)) {
    assert.ok(Array.isArray(loaded), at);
    assert.equal(loaded.length, saved.length, `${at}: discarded saved entries`);
  }
  for (const [field, value] of Object.entries(saved)) {
    assertRetained(value, (loaded as RecordValue)[field], `${at}.${field}`);
  }
}
function assertLoads(column: string, value: unknown, description: string) {
  const result = columns[column]!.safeParse(value);
  assert.ok(
    result.success,
    `${description} no longer loads. Stored data must remain readable (ADR 0006).\n${result.success ? "" : result.error.message}`,
  );
  if (column === "ReviewEvidence.evidence") {
    // The evidence reader projects the revision, leaving archived facts opaque.
    assert.deepEqual(result.data, {
      revision: (value as RecordValue).revision,
    });
    return;
  }
  assertRetained(value, result.data, description);
}
function samples(column: string) {
  const folder = new URL(`samples/${column}/`, directory);
  const files = existsSync(folder)
    ? readdirSync(folder).filter((file) => file.endsWith(".json"))
    : [];
  assert.ok(
    files.length,
    `Add a fixed stored ${column} record to tests/stored-data/samples/.`,
  );
  return files.map((file) => ({
    file,
    value: JSON.parse(readFileSync(new URL(file, folder), "utf8")) as unknown,
  }));
}
void test("every Json column in the Prisma schema has a registered reader schema", () => {
  const json = Prisma.dmmf.datamodel.models.flatMap((model) =>
    model.fields
      .filter((field) => field.type === "Json")
      .map((field) => `${model.name}.${field.name}`),
  );
  assert.deepEqual(
    json.sort(),
    Object.keys(jsonColumns).sort(),
    "List each Json column with the schema its readers parse it with in tests/server/stored-data.test.ts, and add a stored sample of it to tests/stored-data/samples/.",
  );
});

void test("every stored column and row table has an explicit compatibility contract", () => {
  assert.deepEqual(Object.keys(contracts).sort(), Object.keys(columns).sort());
  for (const path of ["before[].table", "after[].table"])
    assert.deepEqual(
      contracts["Operation.changeSet"]![0]!.values[path],
      [...tableNames].sort(),
    );
});
for (const column of Object.keys(columns)) {
  const entries = contracts[column];
  assert.equal(entries?.length, 1, `Expected one contract for ${column}`);
  const contract = entries[0]!;
  const records = samples(column);
  const scope =
    column === "ReviewEvidence.evidence"
      ? "revision"
      : "stored fields or values";
  void test(`${column}: every saved record loads without losing ${scope}`, () => {
    for (const { file, value } of records) {
      if (column in rowTables) {
        for (const key of Object.keys(value as RecordValue))
          assert.ok(
            contract.fields.includes(key),
            `${column}/${file}: unlisted field ${key}`,
          );
      }
      assertLoads(column, value, `${column}/${file}`);
    }
  });
  if (contract.fields.length || Object.keys(contract.values).length)
    void test(`${column}: fixtures cover every recorded field and accepted enum value`, () => {
      const missing: string[] = [];
      for (const path of contract.fields) {
        if (!records.some(({ value }) => locations(value, path).length))
          missing.push(path);
      }
      for (const [path, accepted] of Object.entries(contract.values)) {
        const seen = records.flatMap(({ value }) =>
          locations(value, path).map((at) => readAt(value, at)),
        );
        for (const literal of accepted)
          if (!seen.includes(literal))
            missing.push(`${path} = ${JSON.stringify(literal)}`);
      }
      assert.deepEqual(
        missing,
        [],
        `Add literal saved records covering ${column}: ${missing.join(", ")}`,
      );
    });
  if (contract.optional.length || contract.nullable.length)
    void test(`${column}: historical optional and nullable fields stay readable`, () => {
      for (const path of contract.optional) {
        const split = path.lastIndexOf(".");
        const parentPath = split === -1 ? "" : path.slice(0, split);
        const field = path.slice(split + 1);
        const absent = records.some(({ value }) =>
          locations(value, parentPath).some((at) => {
            const parent = readAt(value, at);
            return (
              parent !== null &&
              typeof parent === "object" &&
              !(field in parent)
            );
          }),
        );
        assert.ok(
          absent,
          `${column}: add a historical record with optional ${path} omitted`,
        );
      }
      for (const path of contract.nullable) {
        if (!path) {
          if (!records.some(({ value }) => value === null))
            assertLoads(column, null, `${column}: value is null`);
          continue;
        }
        let checked = false;
        for (const { file, value } of records)
          for (const at of locations(value, path)) {
            const saved = readAt(value, at);
            if (column === "Operation.changeSet") {
              // Only tombstones have null data. Exercise real edit and delete pairs.
              const row = readAt(value, at.slice(0, -1)) as RecordValue;
              assert.equal(row.deleted, saved === null, `${file}: ${path}`);
              if (saved === null) checked = true;
              continue;
            }
            checked = true;
            if (saved === null) continue;
            const variant = structuredClone(value);
            const parent = readAt(variant, at.slice(0, -1)) as RecordValue;
            parent[at.at(-1)!] = null;
            assertLoads(column, variant, `${column}/${file}: ${path} is null`);
          }
        assert.ok(checked, `${column}: no fixture exercises nullable ${path}`);
      }
    });
}
