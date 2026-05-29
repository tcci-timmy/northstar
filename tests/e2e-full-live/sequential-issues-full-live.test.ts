import test from "node:test";
import { fullLiveEnabled, requireFullLiveEnv } from "./env.ts";

test("two issues sequential full live E2E", (t) => {
  if (!fullLiveEnabled()) {
    t.skip("Set NORTHSTAR_FULL_LIVE=1 to run full live E2E.");
    return;
  }
  requireFullLiveEnv();
  throw new Error("sequential issues full live scenario is not implemented");
});
