import { describe, expect, it } from "vitest";

import { relabel } from "./relabel";
import type { Activity } from "./store";
import { TEXT } from "./text";

const row = (title: string, who?: string): Activity => ({ id: "1", at: 0, kind: "brake", title, who, status: "done" });

describe("the activity in the language on screen", () => {
  it("puts the fixed words in English, and leaves names alone", () => {
    const list = [row(TEXT.es.home.brakeOff, TEXT.es.you), row(TEXT.es.load.title, TEXT.es.you), row("Distribuidora Sur", "Lucía")];
    const en = relabel(list, "en");
    expect(en[0]).toMatchObject({ title: TEXT.en.home.brakeOff, who: TEXT.en.you });
    expect(en[1]!.title).toBe(TEXT.en.load.title);
    expect(en[2]).toBe(list[2]);
    expect(relabel(en, "es")[0]).toMatchObject({ title: TEXT.es.home.brakeOff, who: TEXT.es.you });
  });
});
