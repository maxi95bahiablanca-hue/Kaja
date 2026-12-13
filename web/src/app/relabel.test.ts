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

  it("a manager's payment 'reported by the manager' is said in the language on screen; the manager's own words stay", () => {
    const paid: Activity = { id: "m", at: 0, kind: "pay", title: "Distribuidora Sur", note: `${TEXT.es.approvals.reported} · Compra de mercadería`, status: "done" };
    const en = relabel([paid], "en")[0]!;
    expect(en.note).toBe(`${TEXT.en.approvals.reported} · Compra de mercadería`);
    expect(relabel([en], "es")[0]!.note).toBe(paid.note);
    expect(relabel([{ ...paid, note: TEXT.es.approvals.reported }], "en")[0]!.note).toBe(TEXT.en.approvals.reported);
  });
});
