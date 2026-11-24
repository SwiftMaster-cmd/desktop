import test from "node:test";
import assert from "node:assert/strict";
import { handleDesktop } from "../worker/desktop.mjs";
const origin = "https://desktop.example";
const req = (path, method = "GET", body, extra = {}) =>
  new Request(origin + path, {
    method,
    headers: { "oai-authenticated-user-id": "caller", ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
function bucket() {
  const values = new Map();
  return {
    values,
    async get(k) {
      const v = values.get(k);
      return v ? { json: async () => JSON.parse(v) } : null;
    },
    async put(k, v) {
      values.set(k, v);
    },
    async delete(k) {
      values.delete(k);
    },
  };
}
test("ChatGPT connection rejects anonymous and cross-origin requests; discovery contains no credentials", async () => {
  const env = { BUCKET: bucket() };
  assert.equal(
    (
      await handleDesktop(
        new Request(origin + "/mcp", { method: "POST", body: "{}" }),
        env,
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await handleDesktop(
        req(
          "/api/chatgpt-link",
          "POST",
          {},
          { Origin: "https://other.example" },
        ),
        env,
      )
    ).status,
    403,
  );
  const result = await (
    await handleDesktop(
      req("/mcp", "POST", { id: 1, method: "tools/list" }),
      env,
    )
  ).json();
  assert.ok(
    result.result.tools.some((t) => t.name === "create_calendar_event"),
  );
  assert.ok(result.result.tools.some((t) => t.name === "create_note"));
  assert.ok(!JSON.stringify(result).includes("refreshToken"));
  const missing = await (
    await handleDesktop(
      req("/mcp", "POST", {
        id: 2,
        method: "tools/call",
        params: { name: "list_desktop_items" },
      }),
      env,
    )
  ).json();
  assert.equal(missing.result.isError, true);
});
test("Linking verifies Firebase project; calls are scoped to the linked UID; disconnect removes access", async () => {
  const original = globalThis.fetch;
  const env = { BUCKET: bucket() };
  let project = "wrong";
  let databaseRead = false;
  globalThis.fetch = async (url) => {
    if (String(url).includes("securetoken.googleapis.com"))
      return Response.json({
        project_id: project,
        user_id: "firebase-user",
        id_token: "private-id-token",
        refresh_token: "private-refresh-token",
      });
    assert.equal(new URL(url).pathname, "/user-desktops/firebase-user.json");
    databaseRead = true;
    return Response.json(
      { items: { n: { id: "n", title: "Private note", archived: false } } },
      { headers: { etag: '"v1"' } },
    );
  };
  try {
    const link = () =>
      handleDesktop(
        req(
          "/api/chatgpt-link",
          "POST",
          { refreshToken: "test-token" },
          { Origin: origin },
        ),
        env,
      );
    assert.equal((await link()).status, 401);
    assert.equal(env.BUCKET.values.size, 0);
    project = "desktop-6562f";
    assert.equal((await link()).status, 200);
    const response = await handleDesktop(
      req("/mcp", "POST", {
        id: 1,
        method: "tools/call",
        params: { name: "list_desktop_items" },
      }),
      env,
    );
    const value = await response.json();
    assert.ok(databaseRead);
    assert.ok(!JSON.stringify(value).includes("private-id-token"));
    assert.equal(
      JSON.parse(value.result.content[0].text).items[0].title,
      "Private note",
    );
    assert.equal(
      (
        await handleDesktop(
          req("/api/chatgpt-link", "DELETE", undefined, { Origin: origin }),
          env,
        )
      ).status,
      200,
    );
    assert.equal(env.BUCKET.values.size, 0);
  } finally {
    globalThis.fetch = original;
  }
});
test("Writes preserve history and reject conflicts rather than overwriting browser changes", async () => {
  const original = globalThis.fetch;
  const env = { BUCKET: bucket() };
  await env.BUCKET.put(
    "chatgpt-links/caller.json",
    JSON.stringify({ uid: "u", refreshToken: "t" }),
  );
  let conflict = false;
  let written;
  const old = {
    id: "n",
    title: "Original",
    content: "text",
    kind: "note",
    color: "blue",
    workspace: "Work",
    pinned: true,
    archived: false,
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("securetoken.googleapis.com"))
      return Response.json({
        project_id: "desktop-6562f",
        user_id: "u",
        id_token: "id",
        refresh_token: "r",
      });
    if (options.method === "PUT") {
      assert.equal(options.headers["if-match"], '"version1"');
      written = JSON.parse(options.body);
      return new Response(null, { status: conflict ? 412 : 200 });
    }
    return Response.json(
      { items: { n: old }, revisions: { n: { 1: old } } },
      { headers: { etag: '"version1"' } },
    );
  };
  const update = (version) =>
    handleDesktop(
      req("/mcp", "POST", {
        id: 1,
        method: "tools/call",
        params: {
          name: "update_desktop_item",
          arguments: { id: "n", version, title: "Changed" },
        },
      }),
      env,
    );
  try {
    const result = await (await update(1)).json();
    assert.ok(!result.result.isError);
    assert.equal(written.items.n.version, 2);
    assert.equal(written.items.n.workspace, "Work");
    assert.equal(written.revisions.n[1].title, "Original");
    assert.equal((await (await update(0)).json()).result.isError, true);
    conflict = true;
    assert.equal((await (await update(1)).json()).result.isError, true);
  } finally {
    globalThis.fetch = original;
  }
});

test("Harvest tools use the linked Firebase contact, enforce versions and preserve other qualities", async () => {
  const { emptyQualities } = await import("../src/people.mjs");
  const original = globalThis.fetch;
  const env = { BUCKET: bucket() };
  await env.BUCKET.put(
    "chatgpt-links/caller.json",
    JSON.stringify({ uid: "u", refreshToken: "r" }),
  );
  const contact = {
    id: "c",
    contactId: "c",
    displayName: "Sample",
    email: "",
    phone: "",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
    qualities: emptyQualities(),
  };
  let written;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("securetoken.googleapis.com"))
      return Response.json({
        project_id: "desktop-6562f",
        user_id: "u",
        id_token: "id",
        refresh_token: "r",
      });
    assert.equal(new URL(url).pathname, "/user-people/u.json");
    if (options.method === "PUT") {
      written = JSON.parse(options.body);
      assert.equal(options.headers["if-match"], '"contact1"');
      return Response.json(written);
    }
    return Response.json(
      { contacts: { c: contact } },
      { headers: { etag: '"contact1"' } },
    );
  };
  const call = (argumentsValue) =>
    handleDesktop(
      req("/mcp", "POST", {
        id: 1,
        method: "tools/call",
        params: { name: "update_harvest", arguments: argumentsValue },
      }),
      env,
    );
  try {
    const value = await (
      await call({
        contactId: "c",
        version: 1,
        quality: "love",
        haveFound: true,
      })
    ).json();
    assert.ok(!value.result.isError);
    assert.equal(written.contacts.c.qualities.love.canFind, true);
    assert.equal(written.contacts.c.qualities.love.haveFound, true);
    assert.equal(written.contacts.c.qualities.peace.haveFound, false);
    assert.equal(written.contacts.c.version, 2);
    assert.equal(
      (
        await (
          await call({
            contactId: "c",
            version: 99,
            quality: "love",
            haveFound: true,
          })
        ).json()
      ).result.isError,
      true,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("Connection status explains missing links and never exposes stored tokens", async () => {
  const env = { BUCKET: bucket() };
  const missing = await (
    await handleDesktop(req("/api/chatgpt-link"), env)
  ).json();
  assert.equal(missing.linked, false);
  assert.equal(missing.ready, false);
  await env.BUCKET.put(
    "chatgpt-links/caller.json",
    JSON.stringify({ uid: "u", refreshToken: "secret-refresh" }),
  );
  const original = globalThis.fetch;
  globalThis.fetch = async (url) =>
    String(url).includes("securetoken.googleapis.com")
      ? Response.json({
          project_id: "desktop-6562f",
          user_id: "u",
          id_token: "secret-id",
          refresh_token: "secret-refresh",
        })
      : Response.json(null);
  try {
    const result = await (
      await handleDesktop(req("/api/chatgpt-link"), env)
    ).json();
    assert.equal(result.ready, true);
    assert.ok(!JSON.stringify(result).includes("secret-"));
  } finally {
    globalThis.fetch = original;
  }
});

test("Contact and quality-definition write tools preserve existing people and reject stale edits", async () => {
  const { applyPersonUpdate } = await import("../src/people.mjs");
  const original = globalThis.fetch;
  const env = { BUCKET: bucket() };
  await env.BUCKET.put(
    "chatgpt-links/caller.json",
    JSON.stringify({ uid: "u", refreshToken: "r" }),
  );
  let current = applyPersonUpdate({}, "existing", {
    displayName: "Existing",
    phone: "old",
    email: "old@example.com",
  });
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("securetoken.googleapis.com"))
      return Response.json({
        project_id: "desktop-6562f",
        user_id: "u",
        id_token: "id",
        refresh_token: "r",
      });
    assert.equal(new URL(url).pathname, "/user-people/u.json");
    if (options.method === "PUT") {
      assert.equal(options.headers["if-match"], '"current"');
      current = JSON.parse(options.body);
      return Response.json(current);
    }
    return Response.json(current, { headers: { etag: '"current"' } });
  };
  const call = async (name, args) =>
    (
      await (
        await handleDesktop(
          req("/mcp", "POST", {
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
          env,
        )
      ).json()
    ).result;
  try {
    assert.ok(
      !(
        await call("create_contact", {
          displayName: "New",
          phone: "555",
          email: "new@example.com",
        })
      ).isError,
    );
    assert.equal(Object.keys(current.contacts).length, 2);
    assert.ok(
      !(
        await call("update_contact", {
          contactId: "existing",
          version: 1,
          phone: "updated",
        })
      ).isError,
    );
    assert.equal(current.contacts.existing.email, "old@example.com");
    assert.equal(current.contacts.existing.phone, "updated");
    assert.equal(current.contacts.existing.contactId, "existing");
    assert.equal(
      (
        await call("update_contact", {
          contactId: "existing",
          version: 1,
          displayName: "Stale",
        })
      ).isError,
      true,
    );
    assert.ok(
      !(
        await call("update_harvest_quality", {
          quality: "love",
          version: 0,
          name: "Care",
        })
      ).isError,
    );
    const form = JSON.parse(
      (await call("get_harvest_form", {})).content[0].text,
    );
    assert.equal(form.qualities.find((q) => q.id === "love").name, "Care");
    assert.equal(current.contacts.existing.qualities.love.canFind, false);
    assert.equal(
      (
        await call("update_harvest_quality", {
          quality: "love",
          version: 0,
          name: "Stale",
        })
      ).isError,
      true,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("Dedicated note tools preserve shortcut types and expose only notes in list_notes", async () => {
  const env = { BUCKET: bucket() };
  await env.BUCKET.put(
    "chatgpt-links/caller.json",
    JSON.stringify({ uid: "u", refreshToken: "r" }),
  );
  const original = globalThis.fetch;
  let current = {
    items: {
      n: {
        id: "n",
        kind: "note",
        title: "Note",
        content: "text",
        workspace: "Personal",
        color: "teal",
        pinned: false,
        archived: false,
        version: 1,
      },
      s: {
        id: "s",
        kind: "link",
        title: "Shortcut",
        content: "https://example.com",
        workspace: "Personal",
        color: "teal",
        pinned: false,
        archived: false,
        version: 1,
      },
    },
  };
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("securetoken.googleapis.com"))
      return Response.json({
        project_id: "desktop-6562f",
        user_id: "u",
        id_token: "id",
        refresh_token: "r",
      });
    if (options.method === "PUT") {
      current = JSON.parse(options.body);
      return Response.json(current);
    }
    return Response.json(current, { headers: { etag: '"v"' } });
  };
  const call = async (name, args = {}) =>
    (
      await (
        await handleDesktop(
          req("/mcp", "POST", {
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
          env,
        )
      ).json()
    ).result;
  try {
    const listed = JSON.parse((await call("list_notes")).content[0].text);
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].kind, "note");
    assert.equal(
      (await call("update_note", { id: "s", version: 1, title: "Wrong type" }))
        .isError,
      true,
    );
    assert.ok(
      !(
        await call("create_note", {
          title: "A new note",
          content: "Linked planning",
        })
      ).isError,
    );
    assert.equal(
      Object.values(current.items).filter((i) => i.kind === "note").length,
      2,
    );
    assert.equal(current.items.s.kind, "link");
  } finally {
    globalThis.fetch = original;
  }
});
