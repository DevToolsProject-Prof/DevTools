import { ctx } from "./ctx.js";
import { h, icon, iconButton, emptyState, card, openMenu, openModal, closeModal, copyText, highlight, toast } from "./kit.js";

function ui() { return ctx.state.ui.elements; }
function selected() { return ctx.state.selected; }
const kebab = (name) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
const num = (value) => (Number.isInteger(value) ? String(value) : String(Number(value.toFixed(1))));

async function command(name, args = {}) {
  return ctx.pageCommand(name, { selector: selected()?.selector, ...args });
}

function adopt(snapshot) {
  ctx.state.selected = snapshot;
  ui().allComputed = null;
  ctx.renderView({ keepScroll: true });
}

async function guarded(task) {
  try { return await task(); } catch (error) { toast(error.message, true); return undefined; }
}

async function pick() {
  await ctx.pageCommand("START_INSPECTOR", { reopen: !ctx.isStandalone });
  if (!ctx.isStandalone && window.parent !== window) {
    window.parent.postMessage({ channel: "NEYY_INSPECTOR_FLOATING", action: "minimize" }, "*");
  } else {
    toast("Picker active. Tap an element on the page.");
  }
}

async function clearElement() {
  await ctx.send({ type: "CLEAR_ELEMENT", tabId: ctx.state.tabId });
  await ctx.pageCommand("RESET_ELEMENT_STYLE", {}).catch(() => undefined);
  ctx.state.selected = null;
  ui().allComputed = null;
  await ctx.refreshData({ force: true });
  ctx.renderView();
  toast("Selection and temporary changes cleared");
}

function openAttributeEditor(attribute) {
  const nameField = h("input", { class: "inp mono", value: attribute?.name || "", placeholder: "attribute", autocapitalize: "off", spellcheck: "false", disabled: Boolean(attribute) });
  const valueField = h("textarea", { class: "inp", placeholder: "value", spellcheck: "false" });
  valueField.value = attribute?.value || "";
  const save = h("button", { type: "button", class: "btn primary", onClick: () => guarded(async () => {
    const name = nameField.value.trim();
    if (!name) throw new Error("Enter an attribute name.");
    adopt(await command("SET_ELEMENT_ATTRIBUTE", { name, value: valueField.value }));
    closeModal();
    toast("Attribute saved");
  }) }, "Save");
  const actions = [save];
  if (attribute) {
    actions.unshift(h("button", { type: "button", class: "btn danger", onClick: () => guarded(async () => {
      adopt(await command("REMOVE_ELEMENT_ATTRIBUTE", { name: attribute.name }));
      closeModal();
    }) }, icon("trash", "sm"), "Remove"));
  }
  openModal({ title: attribute ? "Edit attribute" : "Add attribute", body: h("div", { style: "display:grid;gap:12px" }, h("label", { class: "field" }, "Name", nameField), h("label", { class: "field" }, "Value", valueField)), actions });
}

function boxModel(box) {
  const side = (values, title, className, inner) => {
    const [top, right, bottom, left] = values;
    return h("div", { class: `bm-l ${className}` },
      h("span", { class: "lab" }, title),
      h("span", { class: "num t" }, num(top)), h("span", { class: "num r" }, num(right)),
      h("span", { class: "num b" }, num(bottom)), h("span", { class: "num l" }, num(left)),
      inner);
  };
  const content = h("div", { class: "bm-content" }, `${num(box.width)} × ${num(box.height)}`);
  return h("div", { class: "bm" }, side(box.margin, "margin", "bm-margin", side(box.border, "border", "bm-border", side(box.padding, "padding", "bm-padding", content))));
}

function computedCard(sel) {
  const state = ui();
  const list = h("div");
  const count = h("span", { class: "count" });
  const input = h("input", { class: "inp", type: "search", placeholder: "Filter properties", autocomplete: "off", spellcheck: "false", "aria-label": "Filter computed styles", value: state.computedFilter, style: "min-height:40px" });
  const paint = () => {
    const source = state.allComputed || Object.fromEntries(Object.entries(sel.computed || {}).map(([key, value]) => [kebab(key), value]));
    const needle = state.computedFilter.toLowerCase();
    const rows = Object.entries(source).filter(([key, value]) => !needle || `${key} ${value}`.toLowerCase().includes(needle));
    count.textContent = `${rows.length}`;
    list.replaceChildren(...rows.slice(0, 400).map(([key, value]) => h("div", { class: "kv" }, h("dt", {}, highlight(key, state.computedFilter)), h("dd", {}, highlight(String(value), state.computedFilter)))));
    if (!rows.length) list.append(h("div", { class: "pad faint" }, "No matching properties."));
  };
  input.addEventListener("input", () => { state.computedFilter = input.value; paint(); });
  paint();
  const toggle = h("button", { type: "button", class: "btn ghost sm" }, state.allComputed ? "Common only" : "All properties");
  toggle.addEventListener("click", () => guarded(async () => {
    state.allComputed = state.allComputed ? null : await command("GET_COMPUTED_ALL");
    ctx.renderView({ keepScroll: true });
  }));
  return card({ title: "Computed styles", actions: [count, toggle], body: h("div", {}, h("div", { class: "pad" }, input), list) });
}

function stylesCard(sel) {
  const area = h("textarea", { class: "inp", placeholder: "color: #6cc6ff;\nmargin: 0 8px;", spellcheck: "false", autocapitalize: "off", rows: "3" });
  const apply = () => guarded(async () => {
    const declarations = area.value.split(/;(?![^(]*\))/).map((part) => part.trim()).filter(Boolean);
    if (!declarations.length) throw new Error("Write at least one declaration, for example color: red;");
    let latest = null;
    for (const declaration of declarations) {
      const index = declaration.indexOf(":");
      if (index < 1) throw new Error(`Missing ":" in "${declaration}"`);
      latest = await command("APPLY_ELEMENT_STYLE", { property: declaration.slice(0, index).trim(), value: declaration.slice(index + 1).trim() });
    }
    area.value = "";
    adopt(latest);
    toast(`${declarations.length} declaration${declarations.length === 1 ? "" : "s"} applied`);
  });
  const overrides = (sel.overrides || []).map((item) => h("div", { class: "ov" },
    h("code", {}, `${item.property}: ${item.value};`),
    iconButton({ name: "close", label: `Remove ${item.property}`, cls: "ibtn ghost sm", onClick: () => guarded(async () => adopt(await command("REMOVE_STYLE_OVERRIDE", { property: item.property }))) })));
  const body = h("div", {},
    h("div", { class: "stack-v" }, area,
      h("div", { style: "display:flex;gap:8px" }, h("button", { type: "button", class: "btn primary", style: "flex:1", onClick: apply }, "Apply"),
        h("button", { type: "button", class: "btn", disabled: !overrides.length, onClick: () => guarded(async () => { await command("RESET_ELEMENT_STYLE"); adopt(await command("GET_SELECTED_ELEMENT")); toast("Overrides reset"); }) }, "Reset"))),
    ...overrides);
  return card({ title: "Live CSS", count: overrides.length ? `${overrides.length} active` : "temporary", body });
}

function attributesCard(sel) {
  const rows = (sel.attributes || []).map((attribute) => h("div", { class: "attr" },
    h("span", { class: "n" }, attribute.name), h("span", { class: "v" }, attribute.value),
    h("span", { class: "acts" },
      iconButton({ name: "edit", label: `Edit ${attribute.name}`, cls: "ibtn ghost sm", onClick: () => openAttributeEditor(attribute) }))));
  const body = rows.length ? h("div", {}, ...rows) : h("div", { class: "pad faint" }, "This element has no visible attributes.");
  return card({ title: "Attributes", count: rows.length, actions: [iconButton({ name: "plus", label: "Add attribute", cls: "ibtn ghost sm", onClick: () => openAttributeEditor(null) })], body });
}

function moreMenu(anchor) {
  const sel = selected();
  if (!sel) return;
  openMenu(anchor, [
    { label: "Copy CSS selector", icon: "copy", run: () => copyText(sel.selector, "Selector copied") },
    { label: "Copy XPath", icon: "copy", run: () => copyText(sel.xpath, "XPath copied") },
    { label: "Copy outer HTML", icon: "code", run: () => copyText(sel.outerHTML, "HTML copied") },
    { label: "Copy text content", icon: "notes", run: () => copyText(sel.text, "Text copied") },
    "-",
    { label: "Hide element (display: none)", icon: "eye", run: () => guarded(async () => adopt(await command("APPLY_ELEMENT_STYLE", { property: "display", value: "none" }))) },
    { label: "Remove element from page", icon: "trash", danger: true, run: () => guarded(async () => {
      await command("REMOVE_ELEMENT");
      await clearElement();
      toast("Element removed until the page reloads");
    }) }
  ]);
}

export default {
  id: "elements",
  label: "Elements",
  icon: "code",

  signature() {
    const sel = selected();
    return `${ctx.state.data.selectedElementAt ?? ""}:${sel?.selector ?? ""}`;
  },

  toolsSignature() { return selected() ? "has" : "none"; },

  tools(root) {
    root.append(
      h("button", { type: "button", class: "btn primary", onClick: () => guarded(pick) }, icon("pick", "sm"), "Pick"),
      h("div", { class: "grow title" }, selected() ? `<${selected().tagName}>` : "Elements"),
      iconButton({ name: "refresh", label: "Refresh selection", onClick: () => guarded(async () => { adopt(await ctx.pageCommand("GET_SELECTED_ELEMENT")); toast("Selection refreshed"); }) }),
      iconButton({ name: "trash", label: "Clear selection and temporary changes", cls: "danger", onClick: () => guarded(clearElement) }),
      iconButton({ name: "more", label: "Element actions", onClick: (event, button) => moreMenu(button) }));
  },

  view(root) {
    const sel = selected();
    if (!sel) {
      root.append(emptyState({
        iconName: "pick", title: "No element selected",
        text: "Tap Pick, then tap any element on the page. The sheet slides away while you pick and returns with the result.",
        action: h("button", { type: "button", class: "btn primary", onClick: () => guarded(pick) }, icon("pick", "sm"), "Pick an element")
      }));
      return;
    }
    const classes = (sel.classes || []).map((name) => `.${name}`).join("");
    root.append(h("div", { class: "el-head" }, h("div", { class: "el-tag" }, `<${sel.tagName}`, sel.id ? h("em", {}, `#${sel.id}`) : null, classes ? h("span", {}, classes) : null, ">")));
    const crumbs = h("div", { class: "crumbs" });
    for (const crumb of sel.path || []) {
      crumbs.append(h("button", { type: "button", class: "crumb", onClick: () => guarded(async () => adopt(await ctx.pageCommand("SELECT_BY_SELECTOR", { selector: crumb.selector }))) }, crumb.label));
    }
    crumbs.append(h("button", { type: "button", class: "crumb is-current" }, sel.tagName));
    root.append(crumbs);
    const relation = (name, label, enabled, iconName) => iconButton({ name: iconName, label, cls: enabled ? "" : "", onClick: () => guarded(async () => adopt(await command("SELECT_RELATIVE", { relation: name }))) });
    const buttons = [
      relation("parent", "Select parent", sel.hasParent, "arrow-up"),
      relation("child", "Select first child", sel.childCount > 0, "arrow-down"),
      relation("prev", "Select previous sibling", sel.hasPrev, "arrow-left"),
      relation("next", "Select next sibling", sel.hasNext, "arrow-right"),
      iconButton({ name: "target", label: "Highlight on page", onClick: () => guarded(async () => { await command("HIGHLIGHT_ELEMENT"); toast("Highlighted on the page"); }) })
    ];
    buttons[0].disabled = !sel.hasParent; buttons[1].disabled = !(sel.childCount > 0); buttons[2].disabled = !sel.hasPrev; buttons[3].disabled = !sel.hasNext;
    root.append(h("div", { class: "nav-row" }, ...buttons));
    root.append(card({ title: "Box model", count: `${num(sel.box.width)}×${num(sel.box.height)}`, body: boxModel(sel.box) }));
    root.append(attributesCard(sel));
    root.append(stylesCard(sel));
    root.append(computedCard(sel));
    root.append(card({ title: "HTML", actions: [iconButton({ name: "copy", label: "Copy HTML", cls: "ibtn ghost sm", onClick: () => copyText(sel.outerHTML, "HTML copied") })], body: h("pre", { class: "code" }, sel.outerHTML || "No HTML snapshot available.") }));
    if (sel.text) root.append(card({ title: "Text content", actions: [iconButton({ name: "copy", label: "Copy text", cls: "ibtn ghost sm", onClick: () => copyText(sel.text, "Text copied") })], body: h("pre", { class: "code" }, sel.text) }));
    root.append(card({ title: "Paths", body: h("div", {}, h("button", { type: "button", class: "kv", onClick: () => copyText(sel.selector, "Selector copied") }, h("dt", {}, "CSS"), h("dd", {}, sel.selector)), h("button", { type: "button", class: "kv", onClick: () => copyText(sel.xpath, "XPath copied") }, h("dt", {}, "XPath"), h("dd", {}, sel.xpath))) }));
  }
};
