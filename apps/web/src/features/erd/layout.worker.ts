import ELK from "elkjs/lib/elk.bundled.js";
import { z } from "zod";
import type { LayoutReply } from "./layout.ts";

const requestSchema = z.object({
  id: z.number(),
  graph: z.object({
    id: z.string(),
    layoutOptions: z.record(z.string(), z.string()),
    children: z.array(z.object({ id: z.string(), width: z.number(), height: z.number() })),
    edges: z.array(
      z.object({ id: z.string(), sources: z.array(z.string()), targets: z.array(z.string()) }),
    ),
  }),
});

const elk = new ELK();

function reply(message: LayoutReply) {
  postMessage(message);
}

self.addEventListener("message", async (event: MessageEvent<unknown>) => {
  const request = requestSchema.safeParse(event.data);
  if (!request.success) {
    // Answer a malformed request when its id can be read, so the caller's promise settles.
    const id = z.object({ id: z.number() }).safeParse(event.data);
    if (id.success) reply({ id: id.data.id, error: "The layout request was malformed." });
    return;
  }
  const { id, graph } = request.data;
  try {
    const laidOut = await elk.layout(graph);
    const positions = (laidOut.children ?? []).map((child): [string, number, number] => [
      child.id,
      child.x ?? 0,
      child.y ?? 0,
    ]);
    reply({ id, positions });
  } catch (error) {
    reply({ id, error: error instanceof Error ? error.message : "The layout failed." });
  }
});
