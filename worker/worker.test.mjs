import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import worker from "./worker.js";

const nativeFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = nativeFetch;
});

function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ input: String(input), init });
    return handler(input, init);
  };
  return calls;
}

function assertGenericSecurityHeaders(
  response,
  expectedReferrerPolicy = "strict-origin-when-cross-origin",
) {
  assert.equal(
    response.headers.get("strict-transport-security"),
    "max-age=31536000",
  );
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.equal(response.headers.get("referrer-policy"), expectedReferrerPolicy);
  assert.equal(
    response.headers.get("permissions-policy"),
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  );
  assert.equal(response.headers.get("x-permitted-cross-domain-policies"), "none");
}

function assertIcd10SecurityHeaders(response) {
  assertGenericSecurityHeaders(response, "no-referrer");
}

test("HTTP is redirected to the same HTTPS path and query with 308", async () => {
  const calls = stubFetch(() => {
    throw new Error("upstream must not be called before the HTTPS redirect");
  });

  const response = await worker.fetch(
    new Request("http://tools.kiwi-ai.uk/icd10/?q=a%20b&lang=zh-Hant"),
  );

  assert.equal(response.status, 308);
  assert.equal(
    response.headers.get("location"),
    "https://tools.kiwi-ai.uk/icd10/?q=a%20b&lang=zh-Hant",
  );
  assert.equal(calls.length, 0);
  assertIcd10SecurityHeaders(response);
});

test("only allowlisted headers reach GitHub and ICD-10 HTML receives its compatible CSP", async () => {
  const calls = stubFetch(() =>
    new Response("<html>ok</html>", {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Set-Cookie": "upstream=must-not-leak",
        "X-Upstream": "kept",
      },
    }),
  );

  const response = await worker.fetch(
    new Request("https://tools.kiwi-ai.uk/icd10/", {
      headers: {
        Accept: "text/html",
        Authorization: "Bearer secret",
        Cookie: "session=secret",
        "If-None-Match": '"etag"',
        Range: "bytes=0-99",
        "X-Internal-Secret": "secret",
      },
    }),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, "https://xyzkiwi.github.io/icd10/");
  const sent = new Headers(calls[0].init.headers);
  assert.equal(sent.get("accept"), "text/html");
  assert.equal(sent.get("if-none-match"), '"etag"');
  assert.equal(sent.get("range"), "bytes=0-99");
  assert.equal(sent.get("authorization"), null);
  assert.equal(sent.get("cookie"), null);
  assert.equal(sent.get("x-internal-secret"), null);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("x-upstream"), "kept");
  assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  assertIcd10SecurityHeaders(response);

  const csp = response.headers.get("content-security-policy");
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /https:\/\/static\.cloudflareinsights\.com/);
  assert.match(csp, /connect-src 'self' https:\/\/cloudflareinsights\.com/);
  assert.doesNotMatch(csp, /docs\.google\.com/);
  assert.match(csp, /frame-ancestors 'self'/);
});

test("other proxied apps receive generic headers without an untested CSP", async () => {
  stubFetch(() =>
    new Response("<html>calc</html>", {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    }),
  );

  const response = await worker.fetch(new Request("https://tools.kiwi-ai.uk/calc/"));

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-security-policy"), null);
  assertGenericSecurityHeaders(response);
});

test("upstream error status, status text, headers, and body are preserved", async () => {
  stubFetch(() =>
    new Response("origin unavailable", {
      status: 503,
      statusText: "Service Unavailable",
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Set-Cookie": "error-cookie=must-not-leak",
        "X-Upstream-Error": "yes",
      },
    }),
  );

  const response = await worker.fetch(
    new Request("https://tools.kiwi-ai.uk/icd10/unavailable"),
  );

  assert.equal(response.status, 503);
  assert.equal(response.statusText, "Service Unavailable");
  assert.equal(await response.text(), "origin unavailable");
  assert.equal(response.headers.get("x-upstream-error"), "yes");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assertIcd10SecurityHeaders(response);
});

test("conditional 304 responses remain bodyless and retain validators", async () => {
  stubFetch(() =>
    new Response(null, {
      status: 304,
      statusText: "Not Modified",
      headers: { ETag: 'W/"current"' },
    }),
  );

  const response = await worker.fetch(
    new Request("https://tools.kiwi-ai.uk/icd10/", {
      headers: { "If-None-Match": 'W/"current"' },
    }),
  );

  assert.equal(response.status, 304);
  assert.equal(response.headers.get("etag"), 'W/"current"');
  assert.equal(await response.text(), "");
  assertIcd10SecurityHeaders(response);
});

test("HEAD is forwarded without a body and receives security headers", async () => {
  const calls = stubFetch((_input, init) => {
    assert.equal(init.method, "HEAD");
    return new Response(null, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ETag: '"head-etag"',
      },
    });
  });

  const response = await worker.fetch(
    new Request("https://tools.kiwi-ai.uk/icd10/", { method: "HEAD" }),
  );

  assert.equal(calls.length, 1);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("etag"), '"head-etag"');
  assert.equal(await response.text(), "");
  assertIcd10SecurityHeaders(response);
});

test("an upstream fetch rejection becomes a safe non-cacheable 502", async () => {
  stubFetch(() => Promise.reject(new Error("network failure with sensitive details")));

  const response = await worker.fetch(
    new Request("https://tools.kiwi-ai.uk/icd10/?q=private"),
  );

  assert.equal(response.status, 502);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await response.text(), "Bad Gateway");
  assertIcd10SecurityHeaders(response);
});

test("non-GET/HEAD methods are rejected locally", async () => {
  const calls = stubFetch(() => {
    throw new Error("upstream must not receive POST");
  });

  const response = await worker.fetch(
    new Request("https://tools.kiwi-ai.uk/icd10/", {
      method: "POST",
      body: "not forwarded",
    }),
  );

  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET, HEAD");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(calls.length, 0);
  assertIcd10SecurityHeaders(response);
});

test("missing tool trailing slash keeps the query and receives security headers", async () => {
  const calls = stubFetch(() => {
    throw new Error("upstream must not be called for canonical redirect");
  });

  const response = await worker.fetch(
    new Request("https://tools.kiwi-ai.uk/icd10?source=bookmark"),
  );

  assert.equal(response.status, 301);
  assert.equal(
    response.headers.get("location"),
    "https://tools.kiwi-ai.uk/icd10/?source=bookmark",
  );
  assert.equal(calls.length, 0);
  assertIcd10SecurityHeaders(response);
});

test("download proxy keeps range support while stripping credentials", async () => {
  const calls = stubFetch(() =>
    new Response("partial zip", {
      status: 206,
      headers: {
        "Content-Type": "application/zip",
        "Content-Range": "bytes 0-10/100",
        "Set-Cookie": "github=must-not-leak",
      },
    }),
  );

  const response = await worker.fetch(
    new Request("https://tools.kiwi-ai.uk/medcloud.zip", {
      headers: {
        Authorization: "Bearer secret",
        Cookie: "session=secret",
        Range: "bytes=0-10",
      },
    }),
  );

  assert.equal(response.status, 206);
  assert.equal(
    calls[0].input,
    "https://github.com/xyzKIWI/CloudMedicationHelper/releases/latest/download/CloudMedicationHelper.zip",
  );
  const sent = new Headers(calls[0].init.headers);
  assert.equal(sent.get("range"), "bytes=0-10");
  assert.equal(sent.get("authorization"), null);
  assert.equal(sent.get("cookie"), null);
  assert.equal(response.headers.get("content-disposition"), 'attachment; filename="CloudMedicationHelper.zip"');
  assert.equal(response.headers.get("set-cookie"), null);
  assertGenericSecurityHeaders(response);
});

test("hub index drops github.io-only blocks from the HTML source", async () => {
  const html =
    '<main><div>keep</div>\n<!-- gh-only:start 說明 -->\n<div data-gh-only>MouseJiggle</div>\n<!-- gh-only:end -->\n<p>tail</p></main>';
  const calls = stubFetch(() =>
    new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8", ETag: '"abc"', "Content-Length": String(html.length) },
    }),
  );

  const response = await worker.fetch(new Request("https://tools.kiwi-ai.uk/"));
  const body = await response.text();

  assert.equal(calls[0].input, "https://xyzkiwi.github.io/ed-tools/");
  assert.equal(response.status, 200);
  assert.equal(body, "<main><div>keep</div>\n<p>tail</p></main>");
  assert.equal(response.headers.get("etag"), 'W/"abc"');
  assert.equal(response.headers.get("content-length"), null);
  assertGenericSecurityHeaders(response);
});

test("tool pages are passed through without stripping", async () => {
  const html = "<!-- gh-only:start --><p>x</p><!-- gh-only:end -->";
  stubFetch(() => new Response(html, { headers: { "Content-Type": "text/html" } }));

  const response = await worker.fetch(new Request("https://tools.kiwi-ai.uk/abx/"));

  assert.equal(await response.text(), html);
});

test("er.kiwi-ai.uk keeps the work-program block on the hub index", async () => {
  const html = "<p>a</p><!-- gh-only:start --><div data-gh-only>MouseJiggle</div><!-- gh-only:end --><p>b</p>";
  stubFetch(() => new Response(html, { headers: { "Content-Type": "text/html" } }));

  const response = await worker.fetch(new Request("https://er.kiwi-ai.uk/"));

  assert.equal(await response.text(), html);
});

test("ED monitor ZIP route preserves GET, HEAD and range responses without forwarding credentials", async () => {
  const bytes = Uint8Array.from([80, 75, 3, 4]);
  for (const method of ["GET", "HEAD"]) {
    const calls = stubFetch((_, init) => new Response(init.method === "HEAD" ? null : bytes, {
      status: method === "HEAD" ? 200 : 206,
      headers: { "Content-Type": "application/zip", "Set-Cookie": "synthetic=discard",
        ...(method === "GET" ? { "Content-Range": "bytes 0-3/4" } : {}) }
    }));
    const response = await worker.fetch(new Request("https://er.kiwi-ai.uk/ed-overload-monitor.zip", {
      method, headers: { Cookie: "synthetic=private", Authorization: "Bearer synthetic",
        Range: "bytes=0-3" }
    }));
    assert.equal(calls[0].input,
      "https://xyzkiwi.github.io/ed-tools/releases/ed-overload-monitor/ed-overload-monitor-chrome-0.3.1.zip");
    assert.equal(calls[0].init.method, method);
    const sent = new Headers(calls[0].init.headers);
    assert.equal(sent.get("cookie"), null);
    assert.equal(sent.get("authorization"), null);
    assert.equal(sent.get("range"), "bytes=0-3");
    assert.equal(response.headers.get("content-type"), "application/zip");
    assert.equal(response.headers.get("content-disposition"),
      'attachment; filename="ed-overload-monitor-chrome-0.3.1.zip"');
    assert.equal(response.headers.get("set-cookie"), null);
    if (method === "GET") assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
    else assert.equal(await response.text(), "");
  }
});

test("missing or failed monitor ZIP is not cached or offered as a ZIP attachment", async () => {
  for (const status of [404, 500]) {
    stubFetch(() => new Response("synthetic upstream error", {
      status, headers: { "Content-Type": "text/html", "Content-Disposition": "attachment" }
    }));
    const response = await worker.fetch(new Request("https://er.kiwi-ai.uk/ed-overload-monitor.zip"));
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("content-disposition"), null);
  }
});

test("er-session-extension ZIP route preserves GET and filename", async () => {
  const bytes = Uint8Array.from([80, 75, 3, 4]);
  stubFetch((_, init) => new Response(bytes, {
    status: 200,
    headers: { "Content-Type": "application/zip" }
  }));
  const response = await worker.fetch(new Request("https://er.kiwi-ai.uk/er-session-extension.zip"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-disposition"), 'attachment; filename="er-session-extension-v0.4.3.zip"');
});

test("kmu-note-abbrev ZIP route preserves GET and filename", async () => {
  const bytes = Uint8Array.from([80, 75, 3, 4]);
  stubFetch(() => new Response(bytes, {
    status: 200,
    headers: { "Content-Type": "application/zip" }
  }));
  const response = await worker.fetch(new Request("https://er.kiwi-ai.uk/kmu-note-abbrev.zip"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-disposition"), 'attachment; filename="kmu-note-abbrev-0.4.0-rc1.zip"');
});

test("kmuh-signature-helper ZIP route saves with the version in its filename", async () => {
  const bytes = Uint8Array.from([80, 75, 3, 4]);
  stubFetch(() => new Response(bytes, {
    status: 200,
    headers: { "Content-Type": "application/zip" }
  }));
  const response = await worker.fetch(new Request("https://er.kiwi-ai.uk/kmuh-signature-helper.zip"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-disposition"), 'attachment; filename="kmuh-signature-helper-0.5.1.zip"');
});

test("/se and /se.html redirect to /se/ with security headers", async () => {
  const response1 = await worker.fetch(new Request("https://er.kiwi-ai.uk/se"));
  assert.equal(response1.status, 301);
  assert.equal(response1.headers.get("location"), "https://er.kiwi-ai.uk/se/");
  assertGenericSecurityHeaders(response1);

  const response2 = await worker.fetch(new Request("https://er.kiwi-ai.uk/se.html?ref=ed"));
  assert.equal(response2.status, 301);
  assert.equal(response2.headers.get("location"), "https://er.kiwi-ai.uk/se/?ref=ed");
  assertGenericSecurityHeaders(response2);
});

test("/na, /hyponatremia, and /na/ routes redirect and proxy to xyzkiwi.github.io/na", async () => {
  const r1 = await worker.fetch(new Request("https://er.kiwi-ai.uk/na?preset=siadh"));
  assert.equal(r1.status, 301);
  assert.equal(r1.headers.get("location"), "https://er.kiwi-ai.uk/na/?preset=siadh");
  assertGenericSecurityHeaders(r1);

  const r2 = await worker.fetch(new Request("https://er.kiwi-ai.uk/hyponatremia?from=search"));
  assert.equal(r2.status, 301);
  assert.equal(r2.headers.get("location"), "https://er.kiwi-ai.uk/na/?from=search");
  assertGenericSecurityHeaders(r2);

  const calls = stubFetch(() =>
    new Response("<html>na tool</html>", {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    }),
  );
  const r3 = await worker.fetch(new Request("https://er.kiwi-ai.uk/na/"));
  assert.equal(r3.status, 200);
  assert.equal(calls[0].input, "https://xyzkiwi.github.io/na/");
  assertGenericSecurityHeaders(r3);
});
