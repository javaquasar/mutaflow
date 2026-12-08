#!/usr/bin/env node
import { runContractCli } from "./contracts-cli.js";

process.exitCode = await runContractCli(process.argv.slice(2), {
  cwd: process.cwd(),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});
