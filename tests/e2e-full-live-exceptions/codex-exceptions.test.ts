import test from "node:test";
import { fullLiveExceptionsEnabled, fullLiveExceptionLayerSelected } from "./env.ts";

test("codex full live exception layer clear-skips without live flag", (t) => {
  if (!fullLiveExceptionsEnabled()) {
    t.skip("Set NORTHSTAR_FULL_LIVE_EXCEPTIONS=1 to run Codex full live exception E2E.");
    return;
  }
  if (!fullLiveExceptionLayerSelected("codex")) {
    t.skip("NORTHSTAR_FULL_LIVE_EXCEPTION_LAYER selected a different layer.");
    return;
  }
  throw new Error("Codex full live exception scenarios are not wired yet");
});
