import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DayLink, DaySelection } from "./day-selection";

const url = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(url.search) }));
afterEach(() => vi.unstubAllGlobals());

function render() {
  return renderToStaticMarkup(DaySelection({
    days: { "2026-11-18": "Wednesday run", "2026-11-19": "Thursday rest" },
    children: "Today overview",
  }));
}

describe("local day selection", () => {
  const dayLink = (date: string) => {
    // DayLink renders a SelectLink; render that one level down to reach the Next.js Link.
    const element = DayLink({
      date, selectedDate: "2026-11-18",
      dates: ["2026-11-18", "2026-11-19", "2026-11-20"],
      children: "Day", className: "week-day", "aria-label": "Day",
    });
    return { element, link: element.type(element.props) };
  };

  it("updates history without requesting another server navigation", () => {
    const pushState = vi.fn();
    const preventDefault = vi.fn();
    vi.stubGlobal("window", { history: { pushState } });
    url.search = "day=2026-11-19";
    const { link } = dayLink("2026-11-20");
    expect(link.props["aria-current"]).toBeUndefined();
    expect(link.props.href).toBe("/?day=2026-11-20");
    expect(link.props.prefetch).toBe(false);
    link.props.onNavigate({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(pushState).toHaveBeenCalledWith(null, "", "/?day=2026-11-20");
  });

  it("goes back to today from the selected day or from today itself", () => {
    url.search = "day=2026-11-19";
    const selected = dayLink("2026-11-19");
    expect(selected.element.props["aria-current"]).toBe("true");
    expect(selected.link.props.href).toBe("/");
    expect(dayLink("2026-11-18").link.props.href).toBe("/");
    url.search = "";
    expect(dayLink("2026-11-18").element.props["aria-current"]).toBe("true");
    expect(dayLink("2026-11-19").link.props.href).toBe("/?day=2026-11-19");
  });

  it("shows the overview without a day and rejects dates outside the loaded week", () => {
    for (const search of ["", "day=2026-11-01", "day=toString", "day=__proto__"]) {
      url.search = search;
      expect(render()).toBe("Today overview");
    }
  });

  it("follows the URL for direct links, day switches and back/forward navigation", () => {
    for (const [search, expected] of [
      ["day=2026-11-18", "Wednesday run"],
      ["day=2026-11-19", "Thursday rest"],
      ["day=2026-11-18", "Wednesday run"],
      ["", "Today overview"],
    ]) {
      url.search = search;
      expect(render()).toBe(expected);
    }
  });
});
