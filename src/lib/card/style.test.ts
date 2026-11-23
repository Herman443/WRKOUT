import { describe, expect, it } from "vitest";
import { cardStyleFromParams, cardStyleToParams, DEFAULT_CARD_STYLE, type CardStyle } from "./style";

describe("card style", () => {
  it("leaves defaults out of the query", () => {
    expect(cardStyleToParams(DEFAULT_CARD_STYLE).toString()).toBe("");
    expect(cardStyleFromParams(new URLSearchParams())).toEqual(DEFAULT_CARD_STYLE);
  });

  it("round-trips a styled card", () => {
    const style: CardStyle = { theme: "ink", format: "story", background: "flat", bars: "square", title: "Sunday 10k", hide: ["hr", "brand"] };
    const query = cardStyleToParams(style);
    expect(query.get("hide")).toBe("brand,hr");
    expect(cardStyleFromParams(query)).toEqual({ ...style, hide: ["brand", "hr"] });
  });

  it("falls back to defaults for junk values", () => {
    const style = cardStyleFromParams(new URLSearchParams("theme=neon&format=poster&hide=hr,nope&title=" + "x".repeat(80)));
    expect(style).toMatchObject({ theme: "auto", format: "strava", hide: ["hr"], title: "" });
  });
});
