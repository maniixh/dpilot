import { describe, expect, test } from "bun:test";
import { parseExplorerPath } from "../explorer/paths.ts";
import {
  type DefinitionObject,
  definitionRequest,
  dropRedirect,
  loadDefinition,
  objectLabel,
} from "./definition-model.ts";

const fn: DefinitionObject = {
  target: "c.1",
  db: "shop",
  schema: "public",
  kind: "function",
  name: "with_tax",
  args: "integer",
};
const view: DefinitionObject = { ...fn, kind: "view", name: "order totals", args: null };

describe("definition model", () => {
  test("labels name the object with its arguments", () => {
    expect(objectLabel(fn)).toBe("with_tax(integer)");
    expect(objectLabel({ ...fn, args: "" })).toBe("with_tax()");
    expect(objectLabel({ ...fn, schema: null, args: null })).toBe("with_tax");
    expect(objectLabel(view)).toBe("order totals");
  });

  test("requests carry what each op needs and nothing else", () => {
    const create = { op: "create", kind: "function", schema: "public", text: "x" } as const;
    expect(definitionRequest(create)).toEqual({
      op: "create",
      kind: "function",
      schema: "public",
      name: null,
      args: null,
      text: "x",
      version: null,
      confirmed: false,
    });
    expect(definitionRequest({ op: "replace", object: fn, text: "y", version: "v1" })).toEqual({
      op: "replace",
      kind: "function",
      schema: "public",
      name: "with_tax",
      args: "integer",
      text: "y",
      version: "v1",
      confirmed: false,
    });
    expect(definitionRequest({ op: "drop", object: view, version: null })).toEqual({
      op: "drop",
      kind: "view",
      schema: "public",
      name: "order totals",
      args: null,
      text: null,
      version: null,
      confirmed: false,
    });
  });

  test("a replace sends the version that was loaded with the text", () => {
    const loaded = loadDefinition(fn, "CREATE FUNCTION old", "v1");
    // The object changed elsewhere and the screen refetched; the form still holds v1's text.
    const request = loaded.request("CREATE FUNCTION mine");
    expect(request).toMatchObject({ op: "replace", text: "CREATE FUNCTION mine", version: "v1" });
    expect(loaded.text).toBe("CREATE FUNCTION old");
  });

  test("a drop leaves the dropped object's screens for the database page", () => {
    const here = (url: string) => parseExplorerPath(url);
    const routineUrl = "/c/c.1/db/shop/schema/public/routine/function/with_tax?args=integer";
    expect(dropRedirect(here(routineUrl), fn)).toBe("/c/c.1/db/shop");
    expect(dropRedirect(here(`${routineUrl}&tab=run`), fn)).toBe("/c/c.1/db/shop");
    // "The only one" names it too.
    expect(dropRedirect(here("/c/c.1/db/shop/schema/public/routine/function/with_tax"), fn)).toBe(
      "/c/c.1/db/shop",
    );
    expect(
      dropRedirect(
        here("/c/c.1/db/shop/schema/public/definition/edit/function/with_tax?args=integer"),
        fn,
      ),
    ).toBe("/c/c.1/db/shop");
    expect(dropRedirect(here("/c/c.1/db/shop/schema/public/view/order%20totals"), view)).toBe(
      "/c/c.1/db/shop",
    );
    // Another overload, kind, schema or server stays put.
    expect(dropRedirect(here(routineUrl.replace("integer", "bigint")), fn)).toBeNull();
    expect(dropRedirect(here(routineUrl.replace("function", "procedure")), fn)).toBeNull();
    expect(dropRedirect(here(routineUrl.replace("public", "other")), fn)).toBeNull();
    expect(dropRedirect(here(routineUrl.replace("c.1", "c.2")), fn)).toBeNull();
    expect(dropRedirect(here("/c/c.1/db/shop"), fn)).toBeNull();
    expect(dropRedirect(null, fn)).toBeNull();
  });
});
