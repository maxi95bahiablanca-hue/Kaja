import { describe, expect, it } from "vitest";

import { legacyScheduledPaymentScripts, scheduledPaymentScript } from "./schedule.js";
import { scriptHashOf } from "./scripts.js";

describe("scheduled payments' earlier versions", () => {
  it("are the scripts that still hold schedules on preprod, so their owners can cancel them", () => {
    // v0 (2eb1d95) and v1 (a51993d), as deployed: their schedules wait at these hashes.
    expect(legacyScheduledPaymentScripts().map(scriptHashOf)).toEqual([
      "4de37ac27036954fd909d42ca8406865d0ea53fa1dd2a8191be17d97",
      "c62517e15e696e1cdb6cdaed4d6e1bd16acfdd3543b48754662e2286",
    ]);
    expect(legacyScheduledPaymentScripts().map(scriptHashOf)).not.toContain(scriptHashOf(scheduledPaymentScript()));
  });
});
