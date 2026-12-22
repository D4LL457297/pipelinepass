const test = require("node:test");
const assert = require("node:assert");
const app = require("../server.js");

test("GET / answers 200 with ok", async () => {
  const server = app.listen(0);
  try {
    const res = await fetch("http://127.0.0.1:" + server.address().port + "/");
    assert.strictEqual(res.status, 200);
    assert.strictEqual(await res.text(), "ok");
  } finally {
    server.close();
  }
});
