// getSession() is wrapped in React's cache(). That is safe only while cache() shares
// results inside one server render and does nothing outside it: a Server Action must
// re-read the session after revoking it, and one request must never see another's.
// Vitest loads React's client build, where cache() never shares, so the rule is checked
// against the Server Component runtime that this Next.js version bundles.
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

const PROBE = `
  const { cache, createElement } = require("react");
  const { PassThrough } = require("node:stream");
  const { renderToPipeableStream } = require("next/dist/compiled/react-server-dom-webpack/server.node");
  let reads = 0;
  const read = cache(async () => ++reads);
  const readTwice = async () => [await read(), await read()];
  const render = async () => {
    const seen = [];
    const Reader = async () => { seen.push(...(await readTwice())); return null; };
    const stream = new PassThrough();
    renderToPipeableStream([createElement(Reader, { key: 1 }), createElement(Reader, { key: 2 })], {}).pipe(stream);
    for await (const _ of stream);
    return seen;
  };
  (async () => {
    // The order of a Server Action request: the action runs, then the page re-renders.
    const result = { before: await readTwice(), render: await render() };
    result.action = await readTwice();
    result.nextRender = await render();
    console.log(JSON.stringify(result));
  })();
`;

it("shares a cached read within a render, and never outside or across renders", () => {
  const output = execFileSync(process.execPath, ["--conditions=react-server", "--eval", PROBE], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  expect(JSON.parse(output)).toEqual({
    before: [1, 2],
    render: [3, 3, 3, 3],
    action: [4, 5],
    nextRender: [6, 6, 6, 6],
  });
});
