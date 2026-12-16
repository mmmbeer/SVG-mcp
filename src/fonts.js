import { check, select, parse, serialize, setAttrs } from "./svg.js";
import { fonts, renderer } from "./images.js";
import { inherited, create } from "./contours.js";
const families = ["Inter", "Lora", "Roboto Mono"];
const styles = ["Regular", "Bold", "Italic", "Bold Italic"];
export function listFonts(m) {
  const available = fonts.map((_, index) => ({
    family: families[Math.floor(index / 4)],
    style: styles[index % 4],
  }));
  const used = m
    ? select(m, "text").map((e) => ({ id: e.getAttribute("id"), ...face(e) }))
    : [];
  return { available, used, missing: used.filter((x) => !x.supported) };
}
function face(e) {
  const family = (inherited(e, "font-family") || "Inter")
      .split(",")[0]
      .replace(/['"]/g, "")
      .trim(),
    weight = inherited(e, "font-weight") || "400",
    style = inherited(e, "font-style") || "normal";
  const aliases = {
    "sans-serif": "Inter",
    serif: "Lora",
    monospace: "Roboto Mono",
  };
  const familyName = Object.hasOwn(aliases, family) ? aliases[family] : family;
  const slot = families.findIndex(
    (k) => k.toLowerCase() === familyName.toLowerCase(),
  );
  const index =
    4 * slot +
    +(weight === "bold" || Number(weight) >= 600) +
    2 * +(style === "italic");
  return {
    family,
    weight,
    style,
    supported:
      slot >= 0 &&
      ["400", "700", "normal", "bold"].includes(weight) &&
      ["italic", "normal"].includes(style) &&
      index < fonts.length,
  };
}
export function typography(m, o) {
  const texts = select(m, o.selector ?? "text");
  check(
    texts.length &&
      texts.length <= 100 &&
      texts.every((e) => e.tagName === "text"),
    "Select 1–100 text elements",
  );
  check(
    !m.nodes.some((e) => e.tagName === "style"),
    "Resolve stylesheet rules first",
  );
  let paths = 0;
  for (const e of texts) {
    if (o.action === "set_font") {
      const props = {
        "font-family": o.family ?? "Inter",
        "font-weight": o.weight ?? 400,
        "font-style": o.italic ? "italic" : "normal",
      };
      if (o.fontSize) props["font-size"] = o.fontSize;
      setAttrs(e, props);
      if (e.hasAttribute("style"))
        e.setAttribute(
          "style",
          e
            .getAttribute("style")
            .split(";")
            .filter((v) => !Object.hasOwn(props, v.split(":")[0].trim()))
            .join(";"),
        );
      check(face(e).supported, "Font face unavailable");
      continue;
    }
    check(
      !e.getElementsByTagName("*").length && e.textContent.trim(),
      "Select plain text with visible characters",
    );
    check(
      face(e).supported,
      "Use set_font to choose an available face before outlining",
    );
    const copy = e.cloneNode(true);
    for (const k of [
      "id",
      "opacity",
      "transform",
      "mask",
      "clip-path",
      "style",
      "class",
    ])
      copy.removeAttribute(k);
    for (const k of [
      "font-family",
      "font-weight",
      "font-style",
      "font-size",
      "text-anchor",
      "letter-spacing",
      "dominant-baseline",
      "direction",
    ]) {
      const val = inherited(e, k);
      if (val) copy.setAttribute(k, val);
    }
    setAttrs(copy, { fill: "#000000", stroke: "none", "fill-opacity": 1 });
    const r = renderer(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' +
        (m.box ?? [0, 0, (m.w ?? 1) * 96, (m.h ?? 1) * 96]).join(" ") +
        '">' +
        serialize(copy) +
        "</svg>",
    );
    let shapes;
    try {
      shapes = select(parse(r.toString()), "path");
    } finally {
      r.free();
    }
    check(shapes.length, "No glyph outlines. Check font coverage");
    const group = create(m, e.parentNode, "g", {});
    for (const a of Array.from(e.attributes))
      if (
        !/^(x|y|dx|dy|font-.*|letter-spacing|text-anchor|dominant-baseline)$/.test(
          a.name,
        )
      )
        group.setAttribute(a.name, a.value);
    group.setAttribute(
      "aria-label",
      e.getAttribute("aria-label") || e.textContent,
    );
    for (const p of shapes) {
      check(!p.hasAttribute("transform"), "Unexpected transformed glyph");
      create(m, group, "path", { d: p.getAttribute("d") });
      paths++;
    }
    e.parentNode.replaceChild(group, e);
  }
  return {
    texts: texts.length,
    paths,
    warnings: paths
      ? ["Verify glyph coverage in the preview before saving."]
      : [],
  };
}
