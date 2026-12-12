// Rows of the activity keep their words as written: the fixed ones (the
// brake's, "Load the safe", "You"…) are put in the language on screen.
import type { Activity } from "./store";
import { type Lang, TEXT } from "./text";

const fixed = (l: Lang): string[] => {
  const t = TEXT[l];
  return [t.load.title, t.more.subscription, t.onboarding.opened, t.kinds.faucet, t.home.brakeOn, t.home.brakeOff, t.home.brake, t.you];
};

/** The same rows, with every fixed word in `lang`. */
export function relabel(list: Activity[], lang: Lang): Activity[] {
  const to = fixed(lang);
  const from = (["es", "en"] as Lang[]).filter((l) => l !== lang).map(fixed);
  const swap = (s?: string) => {
    if (s === undefined) return s;
    for (const words of from) {
      const i = words.indexOf(s);
      if (i >= 0) return to[i];
    }
    return s;
  };
  return list.map((a) => {
    const title = swap(a.title)!;
    const who = swap(a.who);
    return title === a.title && who === a.who ? a : { ...a, title, who };
  });
}
