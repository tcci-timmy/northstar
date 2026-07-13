const Module = require("node:module");
const path = require("node:path");

const resolveFilename = Module._resolveFilename;
const yargsPackage = path.dirname(require.resolve("yargs/package.json"));
const yargsCommonJs = path.join(yargsPackage, "index.cjs");

Module._resolveFilename = function resolveC8Dependency(request, parent, isMain, options) {
  if (request === "yargs/yargs") return yargsCommonJs;
  return resolveFilename.call(this, request, parent, isMain, options);
};
