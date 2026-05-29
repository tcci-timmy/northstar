import test from "node:test";
import { fullLiveExceptionsEnabled, fullLiveExceptionLayerSelected } from "./env.ts";

test("recovery full live exception layer clear-skips without live flag", (t) => {
  if (!fullLiveExceptionsEnabled()) {
    t.skip("Set NORTHSTAR_FULL_LIVE_EXCEPTIONS=1 to run recovery full live exception E2E.");
    return;
  }
  if (!fullLiveExceptionLayerSelected("recovery")) {
    t.skip("NORTHSTAR_FULL_LIVE_EXCEPTION_LAYER selected a different layer.");
    return;
  }
  throw new Error("Recovery full live exception scenarios are not wired yet");
});
