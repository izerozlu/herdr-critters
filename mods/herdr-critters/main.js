// Agents as retro cards: a pixel sprite in a scene, a status badge, the space and
// what it's doing. Grouped by machine; each machine has its own scene.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { agents, terminals, spaces, machines, run, setAgentOrder, layout, shared, setShared, theme, openOverlay, closeOverlay, props, checking, keys, window } from "herdr";
import { webcrypto } from "crypto";
import { THEMES, themeById } from "./themes/index.js";
import { live as collapsedPanes, collapse, expand } from "./collapse.js";
import { SpaceList, formatShortcut } from "./spaces.js";

const THEME_KEY = "herdr-critters.theme";
const activeTheme = () => themeById(shared(THEME_KEY));

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, as in the shipped agents mod.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// An agent on another machine has a `machine/` address prefix.
const machineOf = (a) => (a.address.includes("/") ? a.address.split("/")[0] : null);

// A random item from the OS random source, so picks differ on every start.
const pickRandom = (arr) => arr[webcrypto.getRandomValues(new Uint32Array(1))[0] % arr.length];

// Programs whose icon reads better as a plain tint than in brand colors,
// on dark themes only: a light theme keeps the brand colors.
const MONO_KINDS = new Set(["opencode"]);

// A theme is dark when its background is; a plain hex luminance is enough here.
const isDark = (look) => {
  const h = (look.colors.bg ?? "#000000").replace("#", "");
  const n = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5;
};

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();

// Some agents label their terminal "OC | what it's doing". The kind icon already
// says which agent it is, so that short-code prefix goes; Claude keeps its own.
const kindPrefix = /^[A-Za-z0-9]{1,6}\s\|\s/;

// The session's name: the terminal's core name, else the title the agent gives
// its terminal when that says more than the program's name or a folder.
function sessionName(a, terminal) {
  const keep = (a.program?.key ?? "").includes("claude");
  const strip = (s) => (keep ? s : s.replace(kindPrefix, ""));
  if (terminal?.name) return strip(terminal.name);
  const live = clean(strip(a.title));
  const generic = !live || live === a.program?.name || live.toLowerCase() === a.program?.key || /^[~/]|^[A-Za-z]:\\/.test(live) || live.includes("@");
  return generic ? null : live;
}

// The line under the name: "space -> session", else the space and its tab.
function detail(a, tabs, session) {
  if (session) return session;
  const tab = tabs.find((t) => t.id === a.tab);
  return tab?.named ? tab.name : tab ? `tab ${tab.name}` : a.program?.name ?? "";
}

// Cards go under their machine or under their space; the choice is shared state.
const GROUP_KEY = "herdr-critters.group";
const groupBy = () => (shared(GROUP_KEY) === "space" ? "space" : "machine");

// Collapsed groups ("space:<id>" / "machine:<name>") and compact cards (by address),
// each a shared map of id -> true.
const COLLAPSED_KEY = "herdr-critters.collapsed";
const COMPACT_KEY = "herdr-critters.compact";
const isSet = (key, id) => Boolean(shared(key)?.[id]);
function toggle(key, id) {
  const map = { ...(shared(key) ?? {}) };
  if (map[id]) delete map[id];
  else map[id] = true;
  setShared(key, map);
}

// The collapse id of the group an agent shows in.
const groupIdOf = (a) => (groupBy() === "space" ? `space:${a.space}` : `machine:${machineOf(a) ?? ""}`);

// A collapsed pane (pane-collapse) parks its terminal, so the agent leaves agents().
// It stays here as a collapsed card, built from its record and its core terminal,
// after the last agent of its space. `parked` holds the record to expand it.
function withCollapsed(list, all, spaceList) {
  const out = [...list];
  const shown = new Set(list.map((a) => a.address));
  const byAddress = new Map(all.map((t) => [t.address, t]));
  for (const rec of collapsedPanes()) {
    const t = byAddress.get(rec.terminal);
    if (shown.has(rec.terminal) || !t?.status) continue;
    const space = spaceList.find((s) => s.id === rec.space);
    const a = {
      address: rec.terminal,
      pane: null,
      space: rec.space,
      space_name: space?.name ?? "",
      tab: rec.tab,
      tab_index: 0,
      tab_name: "",
      status: t.status,
      app: t.report?.app ?? null,
      program: t.program ?? { name: rec.name },
      title: rec.name,
      seq: 0,
      pinned: t.labels?.["herdr.pinned"] === "true",
      focused: false,
      parked: rec,
    };
    let at = out.length;
    for (let i = out.length - 1; i >= 0; i--) if (out[i].space === rec.space) { at = i + 1; break; }
    out.splice(at, 0, a);
  }
  return out;
}

// Puts a collapsed pane back. cx: an event context.
const expandPane = (a, cx) => cx.spawn(async (cx) => { await expand(a.parked, cx); });

// Where a theme's picked names are stored. A theme can set `namesKey` to keep an old key
// (retro keeps "names" so current users keep their names).
const namesKey = (look) => look.namesKey ?? `names.${look.id}`;

// The art files' type: "svg" by default, "png" for a theme drawn as raster art.
const artExt = (look) => look.artExt ?? "svg";

// A machine's scene: this machine gets the local scene, others take the rest in turn.
function sceneFor(look, m) {
  const order = [null, ...machines().map((x) => x.name).filter((n) => n !== null)];
  const id = m === null ? look.localScene : look.remoteScenes[Math.max(0, order.indexOf(m) - 1) % look.remoteScenes.length];
  return { id, ...look.scenes[id] };
}

export default class RetroAgents extends View {
  init(_props, cx) {
    this.hovered = null;
    this.look = null;
    this.picked = {};
    // The layout's spaces block runs this mod with `props.part: "spaces"`.
    if (props()?.part === "spaces") {
      this.spaceList = new SpaceList(cx, !checking());
      this.scroll = ScrollHandle.new();
    }
  }

  // The status entry for an agent's word; an unknown word reads as idle.
  statusOf(s) {
    return this.look.status[s] ?? this.look.status.idle;
  }

  pixel(el, size, color) {
    return el.font_family(this.look.fonts.pixel).text_size(size).text_color(color);
  }

  // Switch to the active theme; each theme keeps its own picked names, kept across
  // restarts so a name doesn't change under you.
  useTheme(look) {
    if (this.look?.id === look.id) return;
    this.look = look;
    this.picked = JSON.parse(localStorage.getItem(namesKey(look)) ?? "{}");
  }

  // One name from the theme's names per agent, never two the same: an agent keeps its picked
  // name while no earlier agent holds it, else gets a random free one.
  names(list) {
    const out = new Map();
    const taken = new Set();
    const NAMES = this.look.names;
    let dirty = false;
    for (const a of list) {
      let name = this.picked[a.address];
      if (!name || !NAMES.includes(name) || taken.has(name)) {
        const free = NAMES.filter((n) => !taken.has(n));
        name = pickRandom(free.length ? free : NAMES);
        this.picked[a.address] = name;
        dirty = true;
      }
      // Only past 30 agents: the same name again, with a number.
      let unique = name;
      for (let n = 2; taken.has(unique); n++) unique = `${name} ${n}`;
      taken.add(unique);
      out.set(a.address, unique);
    }
    if (dirty) localStorage.setItem(namesKey(this.look), JSON.stringify(this.picked));
    return out;
  }

  // The kind badge: which agent this is, from the program table the host keeps.
  // The program's own icon, else a short mark from its key; no program, no badge.
  kindBadge(a, w) {
    const { colors: C } = this.look;
    const p = a.program;
    const key = (p?.key ?? "").trim();
    if (!p || (!p.icon && !key) || key === "program") return null;
    const size = Math.max(11, Math.round(w * 0.18));
    const box = div()
      .absolute()
      .top(3)
      .left(3)
      .w(size)
      .h(size)
      .flex()
      .items_center()
      .justify_center()
      .bg(C.badgeBg)
      .border(1)
      .border_color(p.color ?? C.idleEdge);
    if (p.icon) return box.child(MONO_KINDS.has(key) && isDark(this.look) ? svg(p.icon).size(size - 5).text_color(C.idleMark) : image(p.icon).size(size - 5));
    return box.child(this.pixel(div(), 8, C.idleMark).child(key.replace(/^[^a-z0-9]+/i, "").slice(0, 2).toUpperCase()));
  }

  // A bigger kind mark beside the agent's name: the program's own icon, else its
  // initials in pixel text; no program, no mark.
  kindIcon(a, size) {
    const { colors: C } = this.look;
    const p = a.program;
    const key = (p?.key ?? "").trim();
    if (!p || (!p.icon && !key) || key === "program") return null;
    if (p.icon && MONO_KINDS.has(key) && isDark(this.look)) return svg(p.icon).size(size).flex_none().text_color(C.text);
    if (p.icon) return image(p.icon).size(size).flex_none();
    return this.pixel(div(), size - 4, C.sub).flex_none().child(key.replace(/^[^a-z0-9]+/i, "").slice(0, 2).toUpperCase());
  }

  // The sprite box: scene, sprite, and the corner badge that tells the state at a glance.
  // `name` is the agent's picked name: each name has its own sprite. The rail has no name
  // to sit beside, so its stages still show the small kind badge in the corner.
  stage(a, scene, w, h, name, rail) {
    const { art, colors: C, status: STATUS } = this.look;
    const kind = rail ? this.kindBadge(a, w) : null;
    const ext = artExt(this.look);
    const st = a.status;
    const spriteW = Math.round(w * 0.66);
    const spriteH = Math.round(spriteW * 0.8);
    const left = Math.round((w - spriteW) / 2);
    // Feet on the bricks: the scene's ground is its bottom 7 of 30 rows.
    const top = h - Math.round(h * (7 / 30)) - spriteH + 2;
    const sprite = image(`${art}/sprite-${name}-${STATUS[st] ? st : "idle"}.${ext}`).absolute().left(left).top(top).w(spriteW).h(spriteH);
    const badge = div()
      .absolute()
      .top(3)
      .right(3)
      .size(Math.max(12, Math.round(w * 0.2)))
      .flex()
      .items_center()
      .justify_center()
      .bg(C.badgeBg)
      .border(1)
      .border_color(st === "idle" ? C.idleEdge : this.statusOf(st).color);
    const mark = {
      idle: () => this.pixel(div(), 9, C.idleMark).frames(["z", "z", "Z", "Z"], 450),
      working: () => this.pixel(div(), 9, STATUS.working.color).frames(["▘", "▝", "▗", "▖"], 140),
      blocked: () => this.pixel(div(), 10, STATUS.blocked.color).child("!").loop("opacity", { from: 0.25, to: 1, period: 700 }),
      done: () => div().text_size(10).font_bold().text_color(STATUS.done.color).child("✓"),
    }[st] ?? (() => div());
    return div()
      .relative()
      .w(w)
      .h(h)
      .flex_none()
      .overflow_hidden()
      .border(2)
      .border_color(st === "idle" ? scene.box : this.statusOf(st).color + C.statusEdgeAlpha)
      .child(image(`${art}/scene-${STATUS[st] ? st : "idle"}.${ext}`).absolute().left(0).top(0).w(w - 4).h(h - 4))
      .child(st === "working" ? sprite.loop("top", { from: top, to: top - 3, period: 520 }) : sprite)
      .child(badge.child(mark()))
      .when(kind, (el) => el.child(kind));
  }

  // A small icon button on a card; a click does `act` and not the card's own click.
  cardButton(id, tooltip, icon, act) {
    const C = this.look.colors;
    return div()
      .id(id)
      .flex_none()
      .p(2)
      .text_color(C.sub)
      .cursor_pointer()
      .hover((el) => el.text_color(C.text))
      .tooltip(tooltip)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        act(cx);
        this.hovered = null;
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(12));
  }

  // The status word in its box.
  statusBox(a) {
    const s = this.statusOf(a.status);
    return this.pixel(div(), 10, s.color)
      .flex_none()
      .mt(-1)
      .px(5)
      .h(17)
      .flex()
      .items_center()
      .border(1)
      .border_color(a.status === "idle" ? this.look.colors.idleBox : s.color)
      .child(s.word);
  }

  // The card's frame: hover, click to focus, and the edge color.
  cardFrame(a, scene) {
    const { colors: C, status: STATUS } = this.look;
    const edge = a.focused ? C.focus : a.status === "blocked" ? STATUS.blocked.color : scene.edge;
    return h_flex()
      .id(`card-${a.address}`)
      .relative()
      .flex_none()
      .items_center()
      .bg(scene.card)
      .border(2)
      .border_color(edge)
      .cursor_pointer()
      .hover((el) => el.bg(scene.edge))
      .on_hover((on, cx) => {
        if (on) this.hovered = a.address;
        else if (this.hovered === a.address) this.hovered = null;
        cx.notify();
      })
      .on_click((_e, cx) => (a.parked ? expandPane(a, cx) : run("pane.focus", { pane: a.pane })))
      .on_mouse_down("right", (_e, cx) => this.openMenu(a, cx));
  }

  // Right-click: a popup at the pointer, drawn by this mod with `props().menu`.
  openMenu(a, cx) {
    cx.stop_propagation();
    this.hovered = null;
    openOverlay({ mod: "herdr-critters", kind: "popup", frame: "none", width: 190, height: 118, props: { menu: a.address } });
  }

  // The context menu: pin, card collapse and group collapse for one agent.
  menu(address) {
    const { colors: C } = this.look;
    const a = withCollapsed(agents(), terminals(), spaces()).find((x) => x.address === address);
    const close = () => closeOverlay(props().overlay);
    if (!a) {
      close();
      return div();
    }
    const group = groupIdOf(a);
    // An async act closes the menu when it ends: closing the popup stops its tasks.
    const item = (id, label, act, wait) => this.pixel(h_flex(), 10, C.sub)
      .id(`menu-${id}`)
      .h(26)
      .px(8)
      .items_center()
      .cursor_pointer()
      .hover((el) => el.bg(C.divider).text_color(C.text))
      .on_click((_e, cx) => {
        if (!wait) {
          act();
          close();
          return;
        }
        cx.spawn(async (cx) => {
          await act(cx);
          close();
        });
      })
      .child(label);
    const pane = a.parked
      ? item("pane", "EXPAND PANE", (cx) => expand(a.parked, cx), true)
      : item("pane", "COLLAPSE PANE", () => collapse({ pane: a.pane, terminal: a.address }), true);
    return v_flex()
      .size_full()
      .p(4)
      .bg(C.bg)
      .border(2)
      .border_color(C.btnEdge)
      .child(item("pin", a.pinned ? "UNPIN" : "PIN TO TOP", () => run("terminal.pin", { terminal: a.address, pinned: !a.pinned })))
      .child(pane)
      .when(!a.parked, (el) => el.child(item("card", isSet(COMPACT_KEY, a.address) ? "EXPAND CARD" : "COLLAPSE CARD", () => toggle(COMPACT_KEY, a.address))))
      .child(item("group", isSet(COLLAPSED_KEY, group) ? "SHOW GROUP" : "COLLAPSE GROUP", () => toggle(COLLAPSED_KEY, group)));
  }

  pinButton(a) {
    return this.cardButton(`pin-${a.address}`, a.pinned ? "Unpin" : "Pin to the top", a.pinned ? "pin-off" : "pin",
      () => run("terminal.pin", { terminal: a.address, pinned: !a.pinned }));
  }

  compactButton(a, compact) {
    if (a.parked) return this.cardButton(`compact-${a.address}`, "Expand the pane", "plus", (cx) => expandPane(a, cx));
    return this.cardButton(`compact-${a.address}`, compact ? "Expand the card" : "Collapse the card", compact ? "plus" : "minus",
      () => toggle(COMPACT_KEY, a.address));
  }

  // A collapsed card: one thin line with a small sprite, the name and the status.
  // A collapsed pane's agent always shows as one.
  compactCard(a, scene, name) {
    const { colors: C, fonts } = this.look;
    const hot = this.hovered === a.address;
    const icon = this.kindIcon(a, 12);
    return this.cardFrame(a, scene)
      .p(3)
      .gap(8)
      .child(this.stage(a, scene, 36, 30, this.picked[a.address]))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(5)
          .items_center()
          .when(icon, (el) => el.child(icon))
          .child(div().min_w(0).font_family(fonts.mono).text_size(fonts.monoSize ?? 20).line_height(fonts.monoLine ?? "18px").text_color(C.text).truncate().child(name)),
      )
      .when(hot, (el) => el.child(this.compactButton(a, true)))
      .when(hot || a.pinned, (el) => el.child(this.pinButton(a)))
      .child(this.statusBox(a).mt(0).mr(2));
  }

  card(a, scene, tabs, name, session) {
    if (a.parked || isSet(COMPACT_KEY, a.address)) return this.compactCard(a, scene, name);
    const { colors: C, fonts } = this.look;
    const hot = this.hovered === a.address;
    const icon = this.kindIcon(a, 16);
    return this.cardFrame(a, scene)
      .p(6)
      .gap(10)
      .child(this.stage(a, scene, 74, 62, this.picked[a.address]))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(5)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .when(icon, (el) => el.child(icon))
              .child(div().flex_1().min_w(0).font_family(fonts.mono).text_size(fonts.monoSize ?? 20).line_height(fonts.monoLine ?? "18px").text_color(C.text).truncate().child(name))
              .child(this.statusBox(a)),
          )
          .child(div()
            .font_family(fonts.mono)
            .text_size(fonts.descSize ?? 17)
            .line_height(fonts.descLine ?? "19px")
            .text_color(C.sub).truncate().child(detail(a, tabs, session))),
      )
      .child(h_flex().absolute().bottom(4).right(4)
        .when(hot, (el) => el.child(this.compactButton(a, false)))
        .when(hot || a.pinned, (el) => el.child(this.pinButton(a))));
  }

  // A small outlined button in the top bar.
  headerButton(id, tooltip, onClick, label) {
    const C = this.look.colors;
    return this.pixel(div(), 9, C.sub)
      .id(id)
      .flex_none()
      .px(3)
      .h(15)
      .flex()
      .items_center()
      .border(1)
      .border_color(C.btnEdge)
      .cursor_pointer()
      .hover((el) => el.text_color(C.text).border_color(C.sub))
      .tooltip(tooltip)
      .on_click(onClick)
      .child(label);
  }

  // A group's header; a click collapses or opens the group.
  header(g, collapsed) {
    const { art, colors: C } = this.look;
    const ext = artExt(this.look);
    const busy = g.members.filter((a) => a.status === "working").length;
    return h_flex()
      .id(`group-${g.id}`)
      .flex_none()
      .h(30)
      .pt(6)
      .px(2)
      .gap(7)
      .items_center()
      .cursor_pointer()
      .tooltip(collapsed ? "Show the agents" : "Hide the agents")
      .on_click(() => toggle(COLLAPSED_KEY, g.id))
      .child(div().flex_none().text_color(C.sub).child(svg(`mods/workspace-chrome/${collapsed ? "chevron-right" : "chevron-down"}.svg`).size(12)))
      .child(image(`${art}/icon-machine-${g.scene.id}.${ext}`).w(15).h(11).flex_none())
      .child(this.pixel(div(), 11, g.color ?? C.machine).font_bold().truncate().child(g.label))
      .child(div().flex_1().min_w(8).h(2).bg(g.scene.edge))
      .child(this.pixel(div(), 11, g.scene.label).flex_none().child(`${busy}/${g.members.length}`));
  }

  // A small stage that focuses the agent's pane on a click.
  miniStage(a, scene) {
    const C = this.look.colors;
    return div()
      .id(`rail-${a.address}`)
      .flex_none()
      .border(2)
      .border_color(a.focused ? C.focus : C.clear)
      .cursor_pointer()
      .on_click((_e, cx) => (a.parked ? expandPane(a, cx) : run("pane.focus", { pane: a.pane })))
      .on_mouse_down("right", (_e, cx) => this.openMenu(a, cx))
      .child(this.stage(a, scene, 36, 30, this.picked[a.address], true));
  }

  // The rail: one small stage per agent.
  rail(list, sceneOf) {
    const C = this.look.colors;
    return v_flex()
      .size_full()
      .bg(C.bg)
      .items_center()
      .pt(8)
      .gap(6)
      .overflow_y_scrollbar()
      .children(list.map((a) => this.miniStage(a, sceneOf(a))));
  }

  // The search field the shipped sidebar puts over the spaces on macOS, where
  // the window buttons take the top row.
  search(look, width) {
    const C = look.colors;
    const mac = window()?.platform === "macos";
    const hint = formatShortcut(keys().find((k) => k.section === "global" && k.action === "app.palette")?.keys, mac);
    return this.pixel(h_flex(), 10, C.sub)
      .id("critters-search")
      .h(26)
      .flex_1()
      .min_w(0)
      .items_center()
      .px(8)
      .gap(8)
      .bg(C.badgeBg)
      .border(1)
      .border_color(C.btnEdge)
      .cursor_pointer()
      .hover((el) => el.text_color(C.text).border_color(C.sub))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => run("app.palette"))
      .child(svg("mods/workspace-chrome/search.svg").size(12).flex_none())
      .child(div().flex_1().min_w(0).truncate().child("SEARCH OR RUN"))
      .when(Boolean(hint) && width >= 210, (el) => el.child(div().flex_none().text_size(11).font_family(look.fonts.mono).child(hint)));
  }

  revealSpace() {
    if (this.spaceList.activeAt >= 0) this.scroll.scroll_to_item(this.spaceList.activeAt);
  }

  cancelSpaceDrag(cx) {
    if (this.spaceList.pressed === null) return;
    this.spaceList.pressed = this.spaceList.over = null;
    cx.notify();
  }

  // The spaces part: the same header and frames as the agents part.
  spacesPart(look) {
    const C = look.colors;
    const ext = artExt(look);
    const width = find(layout(), "sidebar")?.size?.px ?? 268;
    const rail = narrow();
    const searchRow = window()?.platform === "macos" && !rail && !window()?.fullscreen;
    const sp = spaces();
    const crew = new Map();
    for (const a of agents()) {
      const c = crew.get(a.space) ?? { busy: 0, total: 0 };
      c.total += 1;
      if (a.status === "working") c.busy += 1;
      crew.set(a.space, c);
    }
    const rows = this.spaceList.rows(look, theme(), rail, sp, (m) => sceneFor(look, m), crew);
    const active = sp.find((s) => s.active)?.id;
    if (active !== this.revealed || this.spaceList.activeAt !== this.revealedAt || this.wasRail !== rail) {
      this.revealed = active;
      this.revealedAt = this.spaceList.activeAt;
      this.wasRail = rail;
      this.revealSpace();
    }
    const newSpace = this.headerButton("critters-new-space", "New space", () => run("space.new"), "+").px(4);
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(C.bg)
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") this.cancelSpaceDrag(cx);
      })
      .when(searchRow, (el) => el.child(h_flex().flex_none().px(10).pt(4).child(this.search(look, width))))
      .child(
        h_flex()
          .flex_none()
          .h(rail ? 30 : 34)
          .px(rail ? 0 : 14)
          .pt(4)
          .items_center()
          .when(rail, (el) => el.justify_center().child(newSpace))
          .when(!rail, (el) => el.justify_between()
            .child(h_flex().flex_1().min_w(0).overflow_hidden().gap(5).items_center()
              .child(image(`${look.art}/icon-dither.${ext}`).size(12).flex_none())
              .child(this.pixel(div(), 11, C.head).flex_none().child("SPACES")))
            .child(h_flex().flex_none().gap(8).items_center()
              .child(this.pixel(div(), 11, C.head).child(String(sp.length)))
              .child(newSpace))),
      )
      .child(v_flex().id("critters-spaces").flex_1().min_h(0).px(rail ? 0 : 10).pb(10).gap(4)
        .when(rail, (el) => el.items_center())
        .overflow_y_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => {
          if (this.spaceList.activeAt < 0) return;
          this.revealSpace();
          cx.notify();
        })
        .on_mouse_up("left", (_e, cx) => this.cancelSpaceDrag(cx))
        .children(rows));
  }

  render() {
    const look = activeTheme();
    this.useTheme(look);
    if (props()?.menu) return this.menu(props().menu);
    if (this.spaceList) return this.spacesPart(look);
    const { art, colors: C, status: STATUS } = look;
    const ext = artExt(look);
    const sceneOf = (a) => sceneFor(look, machineOf(a));

    // agents() comes in machine, space order, so neighbours make a group either way.
    // Pins go first inside their group.
    const bySpace = groupBy() === "space";
    const t = theme();
    const spaceColors = shared("space.colors") ?? {};
    const all = terminals();
    const groups = [];
    for (const a of withCollapsed(agents(), all, spaces())) {
      const m = machineOf(a);
      const key = bySpace ? a.space : m;
      if (groups.at(-1)?.key === key) {
        groups.at(-1).members.push(a);
        continue;
      }
      const scene = sceneOf(a);
      groups.push(bySpace
        ? { key, id: groupIdOf(a), label: (a.space_name || "space").toUpperCase(), color: t[spaceColors[a.space]], scene, members: [a] }
        : { key, id: groupIdOf(a), label: m === null ? "THIS MACHINE" : m.toUpperCase(), scene, members: [a] });
    }
    for (const g of groups) g.members = [...g.members.filter((a) => a.pinned), ...g.members.filter((a) => !a.pinned)];
    const list = groups.flatMap((g) => g.members);
    setAgentOrder(list.map((a) => a.address));

    const names = this.names(list);
    if (narrow()) return this.rail(list, sceneOf);

    const tabs = spaces().flatMap((s) => s.tabs);
    const busy = list.filter((a) => a.status === "working").length;
    const byAddress = new Map(all.map((t) => [t.address, t]));

    // A collapsed group shows only its header.
    const rows = groups.flatMap((g) => {
      const collapsed = isSet(COLLAPSED_KEY, g.id);
      return [
        this.header(g, collapsed),
        ...(collapsed ? [] : g.members.map((a) => this.card(a, g.scene, tabs, names.get(a.address), sessionName(a, byAddress.get(a.address))))),
      ];
    });

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(C.bg)
      .border_t(1)
      .border_color(C.divider)
      .child(
        h_flex()
          .flex_none()
          .h(38)
          .px(14)
          .pt(6)
          .items_center()
          .justify_between()
          .child(h_flex().flex_1().min_w(0).overflow_hidden().gap(5).items_center()
            .child(image(`${art}/icon-dither.${ext}`).size(12).flex_none())
            .child(this.pixel(div(), 11, C.head).flex_none().child("AGENTS"))
            .child(this.headerButton("critters-group", "Group agents by machine or by space", () => setShared(GROUP_KEY, bySpace ? "machine" : "space"), bySpace ? "BY SPACE" : "BY MACHINE"))
            .child(this.headerButton("critters-theme", "Switch the look of the cards", () => setShared(THEME_KEY, THEMES[(THEMES.indexOf(look) + 1) % THEMES.length].id), look.label)))
          .child(this.pixel(div(), 11, busy ? STATUS.working.color : C.head).flex_none().child(`${busy} ${STATUS.working.word}`)),
      )
      .when(list.length === 0, (el) =>
        el.child(v_flex().px(14).pt(10).gap(6)
          .child(this.pixel(div(), 11, C.machine).child("NO PLAYERS YET"))
          .child(div().text_size(11.5).text_color(C.sub).child("Agents show up here when they report their status."))))
      .child(v_flex().id("critters-list").flex_1().min_h(0).px(10).pb(10).gap(8).overflow_y_scrollbar().children(rows));
  }
}
