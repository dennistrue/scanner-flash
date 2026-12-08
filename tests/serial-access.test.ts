import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SerialAccessHelp } from "../app/SerialAccessHelp";
import { serialAccessIssue } from "../lib/serial-access";

test("denied serial access provides permission recovery instructions", () => {
  for (const name of ["SecurityError", "NotAllowedError"]) {
    const issue = serialAccessIssue(new DOMException("Access denied", name));
    assert.equal(issue, "blocked");
    const html = renderToStaticMarkup(createElement(SerialAccessHelp, { issue: issue! }));
    assert.match(html, /Serial port access was blocked/);
    assert.match(html, /Site settings/);
    assert.match(html, /Serial ports/);
    assert.match(html, /Ask/);
    assert.match(html, /IT team/);
    assert.match(html, /Refresh/);
  }
});

test("ambiguous cancellation or suppressed chooser offers help without claiming a block", () => {
  const issue = serialAccessIssue(new DOMException("No port selected by the user.", "NotFoundError"));
  assert.equal(issue, "no-selection");
  const html = renderToStaticMarkup(createElement(SerialAccessHelp, { issue: issue! }));
  assert.match(html, /If you cancelled/);
  assert.match(html, /If no window appeared/);
  assert.match(html, /may be blocked/);
  assert.doesNotMatch(html, /access was blocked/);
});

test("transport and unknown failures are not labelled as permission failures", () => {
  for (const error of [new DOMException("Port lost", "NetworkError"), new Error("Timeout"), null]) {
    assert.equal(serialAccessIssue(error), undefined);
  }
});
