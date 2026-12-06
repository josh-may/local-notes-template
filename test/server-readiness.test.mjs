import assert from "node:assert/strict";
import { test } from "node:test";
import serverModule from "../browser-app/server.js";

test("readiness endpoint verifies the notes directory", async (t) => {
  const server = serverModule.createServer();
  t.after(async () => {
    if (server.listening) {
      await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${baseUrl}/api/ready`);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});
