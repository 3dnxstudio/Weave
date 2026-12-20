import { WeaveDoc, type AppSchema } from "@weave/crdt";

/** Items an example starts with, by shared list. */
export type Seed = Record<string, Array<Record<string, unknown>>>;

/**
 * Builds the state of a room that already contains `seed`, as the JSON expected by a client.
 * Lists the program does not declare are skipped: the source may have been edited since.
 */
export function seedState(schema: AppSchema, room: string, seed: Seed): string {
  const doc = new WeaveDoc({ nodeId: "seed", room, schema: schema.shared });
  for (const [list, items] of Object.entries(seed)) {
    if (schema.shared[list]?.kind !== "or-list") continue;
    for (const item of items) doc.listPush(list, item);
  }
  return JSON.stringify(doc.state());
}
