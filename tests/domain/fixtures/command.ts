import type { Command } from "../../../src/domain/engine";

type WithoutId<T> = T extends { id: string } ? Omit<T, "id"> : never;
export type CommandInput = WithoutId<Command>;
