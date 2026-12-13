#!/usr/bin/env node
import { main } from "../src/cli.mjs";

Promise.resolve(main()).then((code) => {
  if (typeof code === "number") process.exitCode = code;
});
