import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@libsql/client";
import { DataFactory } from "@wazootech/sparql-engine/data-model";
import { rdfStarWorld } from "@wazootech/worlds-sdk/testing";
import { createLibsqlWorldsSdk } from "./create-libsql-sdk.ts";
import { decodeTripleTerm, encodeTripleTerm } from "./triple-term.ts";

const { blankNode, literal, namedNode, quad } = DataFactory;

type LibsqlWorldsSdk = Awaited<ReturnType<typeof createLibsqlWorldsSdk>>;

/** exportNQuads returns the world as sorted N-Quads lines. */
async function exportNQuads(sdk: LibsqlWorldsSdk): Promise<string[]> {
  const response = await sdk.export({
    format: { kind: "serialized", contentType: "application/n-quads" },
  });
  assert.equal(response.kind, "serialized");
  return response.data.split("\n").filter(Boolean).sort();
}

/** selectObjects runs a one-variable SELECT and returns ?o values. */
async function selectObjects(
  sdk: LibsqlWorldsSdk,
  query: string,
): Promise<string[]> {
  const response = await sdk.sparql({ query });
  if (response.kind !== "select") throw new Error(response.kind);
  return response.data.results.bindings.map((row) => String(row.o?.value));
}

test("a triple term in object position round-trips", async () => {
  const client = createClient({ url: ":memory:" });
  const sdk = await createLibsqlWorldsSdk({ client });
  await sdk.sparql({
    query:
      'INSERT DATA { <urn:bob> <urn:heard> <<( <urn:alice> <urn:likes> "tea"@en--rtl )>> . <urn:bob> <urn:saw> <<( _:x <urn:p> <<( <urn:a> <urn:b> "q\\"\\n" )>> )>> }',
  });

  const lines = await exportNQuads(sdk);
  assert.equal(lines.length, 2);
  assert.match(
    lines[0],
    /^<urn:bob> <urn:heard> <<\( <urn:alice> <urn:likes> "tea"@en--rtl \)>> \.$/,
  );
  assert.match(lines[1], /<urn:bob> <urn:saw> <<\( _:\S+ <urn:p> <<\(/);

  assert.deepEqual(
    await selectObjects(
      sdk,
      "SELECT ?o WHERE { <urn:bob> <urn:heard> <<( ?s ?p ?o )>> }",
    ),
    ["tea"],
  );
  client.close();
});

test("the parity corpus's rdfStarWorld stores and answers its queries", async () => {
  const client = createClient({ url: ":memory:" });
  const sdk = await createLibsqlWorldsSdk({ client });
  await sdk.import({
    source: {
      kind: "serialized",
      data: rdfStarWorld.nquads,
      contentType: "application/n-quads",
    },
  });
  assert.equal((await exportNQuads(sdk)).length, rdfStarWorld.totalQuads);

  for (const sparqlCase of rdfStarWorld.sparql ?? []) {
    const response = await sdk.sparql({ query: sparqlCase.query });
    if (response.kind !== "select") throw new Error(response.kind);
    assert.deepEqual(
      response.data.results.bindings,
      sparqlCase.expected.kind === "select" ? sparqlCase.expected.bindings : [],
      sparqlCase.name,
    );
  }
  client.close();
});

test("a bound triple term matches and deletes only itself", async () => {
  const client = createClient({ url: ":memory:" });
  const sdk = await createLibsqlWorldsSdk({ client });
  await sdk.sparql({
    query:
      "INSERT DATA { <urn:a> <urn:p> <<( <urn:s> <urn:p> <urn:o> )>> . <urn:b> <urn:p> <<( <urn:s> <urn:p> <urn:other> )>> }",
  });
  const subjects = async (): Promise<string[]> => {
    const response = await sdk.sparql({
      query: "SELECT ?s WHERE { ?s <urn:p> <<( <urn:s> <urn:p> <urn:o> )>> }",
    });
    if (response.kind !== "select") throw new Error(response.kind);
    return response.data.results.bindings.map((row) => String(row.s?.value));
  };
  assert.deepEqual(await subjects(), ["urn:a"]);

  await sdk.sparql({
    query: "DELETE DATA { <urn:a> <urn:p> <<( <urn:s> <urn:p> <urn:o> )>> }",
  });
  assert.deepEqual(await subjects(), []);
  assert.equal((await exportNQuads(sdk)).length, 1);
  client.close();
});

test("encodeTripleTerm and decodeTripleTerm are inverses", () => {
  const term = quad(
    blankNode("b1"),
    namedNode("urn:p"),
    quad(
      namedNode("urn:s"),
      namedNode("urn:q>"),
      literal('a\\b"c\u0000\r\né', namedNode("urn:dt")),
    ),
  );
  const text = encodeTripleTerm(term);
  assert.ok(decodeTripleTerm(text).equals(term));
  assert.equal(encodeTripleTerm(decodeTripleTerm(text)), text);
  assert.throws(() => decodeTripleTerm('["I","urn:not-a-triple"]'));
  const tagged = quad(
    namedNode("urn:s"),
    namedNode("urn:p"),
    literal("x", { language: "ar", direction: "rtl" }),
  );
  assert.ok(decodeTripleTerm(encodeTripleTerm(tagged)).equals(tagged));
});
