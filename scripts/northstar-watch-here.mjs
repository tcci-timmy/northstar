#!/usr/bin/env node
import { runWatchHere } from "./lib/watch-here.mjs";

const result = runWatchHere();
process.exitCode = typeof result.status === "number" ? result.status : 1;
