import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";

/** Calendar meeting keys the user chose not to record, persisted as a JSON array. */
export class SkipList {
  readonly #file: string;
  readonly #keys: Set<string>;

  constructor(file: string) {
    this.#file = file;
    const stored = existsSync(file)
      ? z.array(z.string()).parse(JSON.parse(readFileSync(file, "utf8")))
      : [];
    this.#keys = new Set(stored);
  }

  has(key: string): boolean {
    return this.#keys.has(key);
  }

  keys(): Set<string> {
    return new Set(this.#keys);
  }

  toggle(key: string): void {
    if (!this.#keys.delete(key)) this.#keys.add(key);
    writeFileSync(`${this.#file}.tmp`, JSON.stringify([...this.#keys]));
    renameSync(`${this.#file}.tmp`, this.#file);
  }
}
