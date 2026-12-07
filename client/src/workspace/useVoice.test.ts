import { describe, expect, it, vi } from "vitest";
import { noticeEvent, pickVoice, speechQueue } from "./useVoice";

describe("voice", () => {
  it("maps Cortex notices to sound-pack events", () => {
    expect(noticeEvent("info", "Decision D-85: one more run?")).toBe("input.required");
    expect(noticeEvent("paused", "Everything left waits on your cards")).toBe("input.required");
    expect(noticeEvent("info", "Claude hit its 5-hour limit: switched to Copilot")).toBe("resource.limit");
    expect(noticeEvent("info", "A88 capture failed twice")).toBe("task.error");
    expect(noticeEvent("done", "Run ended. Bullet marks fixed")).toBe("task.complete");
  });
  it("prefers a British male voice, then any British, then a US male", () => {
    const v = (name: string, lang: string) => ({ name, lang }) as SpeechSynthesisVoice;
    expect(pickVoice([v("Microsoft Zira", "en-US"), v("Microsoft Hazel", "en-GB"), v("Microsoft George", "en-GB")], "")?.name).toBe("Microsoft George");
    expect(pickVoice([v("Microsoft Zira", "en-US"), v("Microsoft Hazel", "en-GB")], "")?.name).toBe("Microsoft Hazel");
    expect(pickVoice([v("Microsoft Zira Desktop", "en-US"), v("Microsoft David Desktop", "en-US")], "")?.name).toBe("Microsoft David Desktop");
    expect(pickVoice([v("Microsoft Zira", "en-US")], "Microsoft Zira")?.name).toBe("Microsoft Zira");
  });
});

describe("speechQueue", () => {
  it("never plays two voices at once, and clear() drops waiting ones", async () => {
    const q = speechQueue();
    const log: string[] = [];
    let live = 0;
    const job = (name: string) => async () => {
      live++;
      log.push(`${name}:${live}`);
      await new Promise((r) => setTimeout(r, 5));
      live--;
    };
    q.push(job("clip"));
    q.push(job("readout"));
    await q.push(job("next"));
    expect(log).toEqual(["clip:1", "readout:1", "next:1"]);
    let seen = true;
    const held = q.push(async (alive) => { q.clear(); seen = alive(); });
    const dropped = vi.fn(async () => {});
    await q.push(dropped);
    await held;
    expect(seen).toBe(false);
    expect(dropped).not.toHaveBeenCalled();
  });
});
