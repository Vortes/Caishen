import { readFileSync } from "node:fs";
import {
  bookSchema,
  closePartnerLedger,
  type Book,
} from "../../../src/domain/engine";
import { buildDevelopmentSeed } from "../../../src/server/dev/seed-scenarios";
import { buildCommandCorpus } from "./command-corpus";

export function buildRowBooks() {
  const corpus = buildCommandCorpus();
  const seed = buildDevelopmentSeed({
    userId: "alex",
    partnerId: "jordan",
    asOf: "2026-10-21",
  });
  const sample = bookSchema.parse(
    JSON.parse(
      readFileSync(
        new URL("./every-stored-value-book.json", import.meta.url),
        "utf8",
      ),
    ),
  );
  const books: [string, Book][] = [
    ["development seed", seed.book],
    ["stored sample", sample],
    ...corpus.steps.map((step, index): [string, Book] => [
      `corpus step ${index + 1} (${step.command.type})`,
      step.after,
    ]),
    [
      "a budget after its partnership ended",
      closePartnerLedger(corpus.book, "alex", {
        id: "parted",
        name: "Jordan",
        at: "2026-10-28T12:00:00.000Z",
        by: "jordan",
      }),
    ],
  ];
  return { books, seed, sample, corpus };
}
