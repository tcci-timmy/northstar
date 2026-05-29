import test from "node:test";
import { fullLiveExceptionsEnabled, fullLiveExceptionLayerSelected } from "./env.ts";

test("github full live exception layer clear-skips without live flag", (t) => {
  if (!fullLiveExceptionsEnabled()) {
    t.skip("Set NORTHSTAR_FULL_LIVE_EXCEPTIONS=1 to run GitHub full live exception E2E.");
    return;
  }
  if (!fullLiveExceptionLayerSelected("github")) {
    t.skip("NORTHSTAR_FULL_LIVE_EXCEPTION_LAYER selected a different layer.");
    return;
  }
  throw new Error("GitHub full live exception scenarios are not wired yet");
});
