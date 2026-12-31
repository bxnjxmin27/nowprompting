import assert from "node:assert/strict";
import { test } from "node:test";
import { launchdPlist, systemdUnit, windowsCommand } from "../src/service.ts";

test("autostart files cope with awkward paths", () => {
  assert.match(systemdUnit("/opt/my node/node", "/home/100%/$x/cli.js"), /^ExecStart="\/opt\/my node\/node" "\/home\/100%%\/\$\$x\/cli\.js" run$/m);
  assert.match(launchdPlist("/a&b/node", "/c/cli.js", "/log"), /<string>\/a&amp;b\/node<\/string><string>\/c\/cli\.js<\/string><string>run<\/string>/);
  assert.equal(windowsCommand("C:\\Program Files\\nodejs\\node.exe", "C:\\x\\cli.js"), 'conhost.exe --headless "C:\\Program Files\\nodejs\\node.exe" "C:\\x\\cli.js" run');
});
