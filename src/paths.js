import paper from "paper/dist/paper-core.js";
import { check } from "./svg.js";
export function asPath(el) {
  const get = (k) => {
    const n = Number(el.getAttribute(k) || 0);
    check(Number.isFinite(n), "Use unitless geometry");
    return n;
  };
  const pt = (x, y) => new paper.Point(get(x), get(y));
  switch (el.tagName) {
    case "path":
      return paper.PathItem.create(el.getAttribute("d"));
    case "rect":
      return new paper.Path.Rectangle(
        new paper.Rectangle(
          pt("x", "y"),
          new paper.Size(get("width"), get("height")),
        ),
        new paper.Size(
          el.hasAttribute("rx") ? get("rx") : get("ry"),
          el.hasAttribute("ry") ? get("ry") : get("rx"),
        ),
      );
    case "circle":
      return new paper.Path.Circle(pt("cx", "cy"), get("r"));
    case "ellipse":
      return new paper.Path.Ellipse({
        center: pt("cx", "cy"),
        radius: [get("rx"), get("ry")],
      });
    case "line":
      return new paper.Path.Line(pt("x1", "y1"), pt("x2", "y2"));
    case "polyline":
    case "polygon":
      return paper.PathItem.create(
        "M" + el.getAttribute("points") + (el.tagName === "polygon" ? "Z" : ""),
      );
    default:
      throw Error("Select a path or primitive shape");
  }
}
