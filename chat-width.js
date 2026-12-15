function element(tag, properties, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

function pointerDrag() {
  let pointer;
  function finish(callback, event) {
    const current = pointer;
    pointer = undefined;
    current?.[callback](event);
  }
  return {
    get active() { return pointer !== undefined; },
    cancel: () => finish("cancel"),
    bind(node, start) {
      node.addEventListener("pointerdown", (event) => {
        if (pointer || event.button !== 0) return;
        const handlers = start(event);
        if (!handlers) return;
        node.setPointerCapture(event.pointerId);
        pointer = { id: event.pointerId, ...handlers };
        handlers.begin(event);
      });
      for (const [eventName, action] of [
        ["pointermove", "move"], ["pointerup", "end"], ["lostpointercapture", "cancel"],
      ]) node.addEventListener(eventName, (event) => {
        if (pointer?.id !== event.pointerId) return;
        if (action === "move") pointer.move(event);
        else finish(action, event);
      });
    },
  };
}

define({
  async activate(api) {
    // ========== 1. Shared layout and saved width ==========
    const minWidth = 480;
    const widthProperty = "--thread-content-max-width";
    const settings = await api.storage.get().catch(() => ({}));
    if (api.signal.aborted) return;

    const isChinese = () => /^zh(?:-|$)/i.test(document.documentElement.lang || navigator.language);
    const local = (zh, en) => isChinese() ? zh : en;
    const languageListeners = new Set();
    const language = {
      getSnapshot: isChinese,
      subscribe(listener) {
        languageListeners.add(listener);
        return () => languageListeners.delete(listener);
      },
    };
    function localize(update) {
      languageListeners.add(update);
      update();
    }

    let width = Number.isFinite(settings.width) && settings.width >= minWidth ? settings.width : null;
    let timeline;
    let backdrop;
    let surface;
    let frame;
    let save = Promise.resolve();

    const sheet = new CSSStyleSheet();
    const marker = (name) => `[data-cx-codexhost-chat-width-${name}]`;
    const cssRule = (selector) => sheet.cssRules[sheet.insertRule(`${selector} {}`, sheet.cssRules.length)].style;
    const layout = cssRule(marker("timeline"));
    const maxWidth = () => Math.max(minWidth, timeline.clientWidth - 32);
    const clamp = (value) => Math.min(maxWidth(), Math.max(minWidth, Math.round(value)));

    function update() {
      const value = timeline && width !== null ? `${clamp(width)}px` : "";
      if (layout.getPropertyValue(widthProperty) !== value) layout.setProperty(widthProperty, value);
      if (!timeline) return;
      const bounds = backdrop.getBoundingClientRect();
      const pane = surface.getBoundingClientRect();
      const track = timeline.getBoundingClientRect();
      const origin = pane.left + surface.clientLeft;
      const positions = [bounds.left + 7, bounds.right - 7];
      const maximum = maxWidth();
      const current = clamp(backdrop.offsetWidth);
      for (const [index, handle] of handles.entries()) {
        handle.style.left = `${positions[index] - origin}px`;
        handle.style.top = `${track.top - pane.top - surface.clientTop}px`;
        handle.style.height = `${track.height}px`;
        handle.hidden = maximum === minWidth;
        handle.toggleAttribute("data-dragging", widthDrag.active);
        handle.setAttribute("aria-valuemax", String(maximum));
        handle.setAttribute("aria-valuenow", String(current));
      }
    }

    function persist(patch) {
      const pending = save.then(async () => {
        if (api.signal.aborted) return;
        const current = await api.storage.get();
        if (!api.signal.aborted) return api.storage.set({ ...current, ...patch });
      });
      save = pending.catch((error) => console.warn("Codex UI Enhancements could not save settings", error));
      return pending;
    }

    // ========== 2. Drag handles ==========
    const widthDrag = pointerDrag();
    function positionLines(event) {
      const y = event.clientY - event.currentTarget.getBoundingClientRect().top;
      for (const handle of handles) handle.style.setProperty("--cx-chat-width-pointer-y", `${y}px`);
    }

    const handles = ["left", "right"].map((edge) => {
      const direction = edge === "left" ? -1 : 1;
      const handle = element("button", { type: "button", className: "cx-chat-width-handle",
        role: "separator", ariaOrientation: "vertical", ariaValueMin: String(minWidth) });
      handle.dataset.edge = edge;
      localize(() => {
        handle.title = local("拖动调整对话宽度，双击恢复默认", "Drag to resize, double-click to reset");
        handle.ariaLabel = local("调整对话宽度", "Resize conversation");
      });

      handle.addEventListener("pointerenter", positionLines);
      handle.addEventListener("pointermove", positionLines);
      widthDrag.bind(handle, (event) => {
        if (!backdrop) return;
        event.preventDefault();
        handle.focus({ preventScroll: true });
        positionLines(event);
        const { clientX } = event;
        const start = backdrop.offsetWidth;
        const previous = width;
        return {
          begin: update,
          move(next) {
            if (next.clientX === clientX && width === previous) return;
            width = clamp(start + (next.clientX - clientX) * direction * 2);
            update();
          },
          end() {
            if (width !== previous) persist({ width });
            update();
          },
          cancel() {
            width = previous;
            update();
          },
        };
      });
      const setWidth = (value) => {
        width = value;
        update();
        persist({ width });
      };
      handle.addEventListener("dblclick", () => setWidth(null));
      handle.addEventListener("keydown", (event) => {
        if (!["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) return;
        event.preventDefault();
        const delta = event.key === "ArrowLeft" ? -32 : 32;
        setWidth(event.key === "Home" ? null : clamp(backdrop.offsetWidth + delta * direction));
      });
      return handle;
    });

    // ========== 3. Follow the active view ==========

    const clockSelector = '[data-codexhost-composer-indicators="true"]';
    const clockWidths = ["scrollWidth", "clientWidth"].map((name) => [
      name, Object.getOwnPropertyDescriptor(Element.prototype, name)?.get,
    ]);
    const guardedClocks = new Map();

    function syncClockMeasurements() {
      for (const [clock, restore] of guardedClocks) {
        if (clock.isConnected && clock.matches(clockSelector)) continue;
        restore();
        guardedClocks.delete(clock);
      }
      for (const clock of document.querySelectorAll(clockSelector)) {
        if (guardedClocks.has(clock) || !Object.isExtensible(clock) ||
            clockWidths.some(([name, read]) => !read || Object.hasOwn(clock, name))) continue;
        // CodexHost reads both dimensions even when the countdown is hidden.
        const guards = clockWidths.map(([name, read]) => [name, function () {
          return this.hidden && this.style.display === "none" ? 0 : read.call(this);
        }]);
        Object.defineProperties(clock, Object.fromEntries(guards.map(([name, get]) => [name, { configurable: true, get }])));
        guardedClocks.set(clock, () => {
          for (const [name, get] of guards) {
            if (Object.getOwnPropertyDescriptor(clock, name)?.get === get) delete clock[name];
          }
        });
      }
    }

    function sync() {
      frame = undefined;
      syncClockMeasurements();
      const main = findVisible("[data-app-shell-active-page] [data-app-shell-main-surface]");
      const next = [...(main ?? document).querySelectorAll("[data-thread-composer-backdrop]")].find((node) =>
        onScreen(node) && node.closest("[data-app-shell-main-surface]") &&
        node.closest("[data-app-action-timeline-scroll]"));
      const nextSurface = next?.closest("[data-app-shell-main-surface]");
      if (next !== backdrop || (nextSurface && !nextSurface.contains(handles[0]))) {
        const nextTimeline = next?.closest("[data-app-action-timeline-scroll]");
        if (next !== backdrop || nextTimeline !== timeline) widthDrag.cancel();
        if (nextTimeline !== timeline) {
          if (timeline) api.dom.unmark(timeline, "timeline");
          timeline = nextTimeline;
          if (timeline) api.dom.mark(timeline, "timeline");
        }
        backdrop = next;
        surface = nextSurface;
        resize.disconnect();
        if (timeline) {
          resize.observe(timeline);
          resize.observe(backdrop);
          resize.observe(surface);
        }
        for (const handle of handles) {
          if (surface && handle.parentElement !== surface) api.dom.mount(handle, surface);
          if (!surface) handle.remove();
        }
      }
      syncPanels(main ?? surface);
      syncHeaderAlignment();
      update();
      syncAppearance();
    }

    function schedule() {
      if (frame === undefined) frame = requestAnimationFrame(sync);
    }

    const resize = new ResizeObserver(schedule);
    let chinese = isChinese();
    const mutations = new MutationObserver((changes) => {
      const nextChinese = isChinese();
      if (chinese !== nextChinese) {
        chinese = nextChinese;
        for (const update of languageListeners) update();
      }
      if (appearanceMode && changes.some(({ attributeName }) => attributeName === "data-theme")) refreshColors();
      schedule();
    });
    api.track(() => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      languageListeners.clear();
      for (const restore of guardedClocks.values()) restore();
      guardedClocks.clear();
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((entry) => entry !== sheet);
    });
    // ========== 4. Independent window and panel colors ==========
    const panelNames = {
      windowColor: "window-panel",
      sidebarColor: "sidebar-panel",
      conversationColor: "conversation-panel",
      rightPanelColor: "right-panel",
    };
    const panelNodes = new Map();
    const onScreen = (node) => node.offsetWidth > 0 && !node.closest('[hidden], [inert], [aria-hidden="true"]');
    const findVisible = (selector, root = document) => Array.from(root.querySelectorAll(selector)).find(onScreen);

    function markPanel(name, node) {
      const previous = panelNodes.get(name);
      if (previous === node) return;
      if (previous) api.dom.unmark(previous, name);
      if (node) {
        api.dom.mark(node, name);
        panelNodes.set(name, node);
      } else panelNodes.delete(name);
    }

    function syncPanels(main) {
      const windowPanel = findVisible("[data-app-shell-frame]");
      if (!windowPanel) {
        for (const name of panelNodes.keys()) markPanel(name);
        return;
      }
      const sidebar = findVisible("[data-sidebar-navigation-root]", windowPanel);
      const surface = main && windowPanel.contains(main) ? main : undefined;
      const legacyRoot = surface?.closest("[data-app-shell-active-page]") ?? windowPanel;
      const conversation = (surface && (findVisible("[data-app-shell-main-content-layout]", surface) ??
        findVisible("[data-app-shell-main-pane]", surface))) ?? findVisible("[data-app-shell-main-content-layout]", legacyRoot);
      markPanel(panelNames.windowColor, windowPanel);
      markPanel(panelNames.sidebarColor, sidebar &&
        (findVisible("[data-slate-sidebar-content]", sidebar) ?? sidebar.closest("[data-app-shell-left-panel-appearance]") ?? undefined));
      markPanel(panelNames.conversationColor, conversation);
      markPanel(panelNames.rightPanelColor, findVisible("[data-app-shell-tabs]", windowPanel));
      markPanel("navigation-rail", findVisible(
        `[data-app-navigation-rail],
         [data-app-shell-workspace-row] > :is(nav, [role="navigation"]):has(+ [data-app-shell-workspace])`,
        windowPanel,
      ));
      markPanel("plugin-catalog", conversation?.querySelector("#plugins-store-page-search") ? conversation : undefined);
    }

    // ========== 5. Header alignment ==========
    const headerLayout = cssRule(`html${marker("macos")}`);

    function syncHeaderAlignment() {
      const frame = panelNodes.get(panelNames.windowColor);
      const conversation = panelNodes.get(panelNames.conversationColor);
      const toolbar = appearanceMode === "macos" && frame && conversation
        ? findVisible("[data-app-shell-main-titlebar] [data-app-shell-header-toolbar]", frame)
        : undefined;
      const toggle = toolbar && findVisible(
        '[data-app-shell-titlebar] button[data-app-shell-workspace-layout-toggle="main"]', frame);
      markPanel("title-toolbar", toolbar);
      markPanel("right-toggle", toggle);
      if (!toolbar) {
        if (headerLayout.length) headerLayout.cssText = "";
        return;
      }
      const header = toolbar.getBoundingClientRect();
      const chat = conversation.getBoundingClientRect();
      const rtl = getComputedStyle(toolbar).direction === "rtl";
      const rightPanel = panelNodes.get(panelNames.rightPanelColor);
      let { left, right } = chat;
      let shift = 0;

      if (toggle) {
        const button = toggle.getBoundingClientRect();
        const currentShift = parseFloat(getComputedStyle(toggle).translate) || 0;
        const expanded = toggle.getAttribute("aria-pressed") === "true";
        const target = expanded && rightPanel ? rightPanel.getBoundingClientRect() : chat;
        shift = rtl ? target.left - button.left + currentShift : target.right - button.right + currentShift;
        const gap = parseFloat(getComputedStyle(conversation).marginInlineEnd) || 0;
        if (!expanded) {
          // The separate toggle and the title island share the conversation's outer edges.
          if (rtl) left = Math.min(right, button.right + shift - currentShift + gap);
          else right = Math.max(left, button.left + shift - currentShift - gap);
        }
      }

      const leftInset = left - header.left;
      const rightInset = header.right - right;
      for (const [property, offset] of [
        ["--cx-island-header-start", rtl ? rightInset : leftInset],
        ["--cx-island-header-end", rtl ? leftInset : rightInset],
        ["--cx-island-toggle-shift", shift],
      ]) {
        const value = `${offset.toFixed(2)}px`;
        if (headerLayout.getPropertyValue(property) !== value) headerLayout.setProperty(property, value);
      }
    }

    const panels = [
      ["windowColor", ["窗口底色", "Window background"],
        ["设置菜单栏和最左侧导航栏后方的颜色", "Set the background behind the menu bar and navigation rail"]],
      ["sidebarColor", ["左侧会话栏", "Conversation list"],
        ["设置会话和项目列表的背景色", "Set the background behind conversations and projects"]],
      ["conversationColor", ["中间对话区", "Conversation"],
        ["设置消息和输入框周围的背景色", "Set the background around messages and the composer"]],
      ["rightPanelColor", ["右侧面板", "Right panel"],
        ["设置右侧标签页区域的背景色", "Set the background of the tabs on the right"]],
    ].map(([key, label, description]) => ({ key, label, description, style: cssRule(marker(panelNames[key])) }));
    const windowStyle = panels[0].style;
    const windowNavigationStyle = cssRule(
      `${marker("window-panel")} > :has(> [role="menubar"]), ${marker("navigation-rail")}`);
    const systemTheme = matchMedia("(prefers-color-scheme: dark)");
    const titlebar = navigator.windowControlsOverlay;
    const normalizeColor = (value) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
      ? value.toLowerCase()
      : null;
    let panelSettings = settings;
    let appearanceMode;

    const hexChannels = (color) => color.slice(1).match(/../g).map((value) => parseInt(value, 16) / 255);

    function luminance(color) {
      const [red, green, blue] = hexChannels(color).map((channel) =>
        channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
      return .2126 * red + .7152 * green + .0722 * blue;
    }

    function nativeScheme() {
      const scheme = document.documentElement.dataset.theme;
      if (scheme === "light" || scheme === "dark") return scheme;
      return systemTheme.matches ? "dark" : "light";
    }

    function panelColorKey(key) {
      return appearanceMode === "macos" ? `macos.${nativeScheme()}.${key}` : key;
    }

    function panelColor(values, key) {
      const storedKey = panelColorKey(key);
      if (storedKey === key || Object.hasOwn(values, storedKey)) return normalizeColor(values[storedKey]);
      const legacy = normalizeColor(values[key]);
      if (!legacy) return null;
      // Saved colors from before this theme had separate palettes follow their original brightness.
      const legacyScheme = luminance(legacy) < .18 ? "dark" : "light";
      return legacyScheme === nativeScheme() ? legacy : null;
    }

    const readableText = (color) => `
      --color-text-primary: contrast-color(${color});
      --color-text-secondary: color-mix(in srgb, var(--color-text-primary) 90%, transparent);
      --color-text-tertiary: var(--color-text-secondary);
      --color-text-secondary-ghost: var(--color-text-tertiary);
      color: var(--color-text-primary);
    `;

    function applyPanelColors(values) {
      panelSettings = values;
      const mode = values.macosMode === true ? "macos" : undefined;
      if (mode !== appearanceMode) {
        if (appearanceMode) api.dom.unmark(document.documentElement, appearanceMode);
        appearanceMode = mode;
        if (mode) api.dom.mark(document.documentElement, mode);
        schedule();
      }
      themeChoice.setAttribute("aria-checked", String(mode === "macos"));
      const windowColor = panelColor(values, "windowColor");
      const windowFill = mode
        ? (windowColor ? `oklch(from ${windowColor} l 0 0)` : "var(--cx-macos-window)")
        : windowColor;
      let keepControlBackdrop = false;
      if (windowColor && titlebar?.visible) {
        const background = luminance(windowColor);
        const symbol = luminance(systemTheme.matches ? "#ffffff" : "#1f1f1f");
        keepControlBackdrop = (Math.max(background, symbol) + .05) / (Math.min(background, symbol) + .05) < 3;
      }
      const navigationColor = keepControlBackdrop || mode ? "transparent" : windowColor;
      windowNavigationStyle.cssText = windowColor ? `background-color: ${navigationColor}; ${readableText(windowFill)}` : "";
      // The native caption buttons keep their system-colored symbols.
      const gradient = `linear-gradient(${windowFill}, ${windowFill})`;
      windowStyle.cssText = keepControlBackdrop ? `
        background-color: transparent;
        ${mode ? "--cx-island-frame-image" : "background-image"}: ${gradient}, ${gradient};
        background-repeat: no-repeat;
        background-position: env(titlebar-area-x, 0px) top, left bottom;
        background-size: env(titlebar-area-width, 100%) env(titlebar-area-height, 0px),
          100% calc(100% - env(titlebar-area-height, 0px));
      ` : windowFill ? `background-color: ${windowFill};` : "";
      for (const { key, style } of panels.slice(1)) {
        const color = panelColor(values, key);
        const fill = mode ? `--cx-macos-${key}: ${color};` : `
          background-color: ${color};
          --app-shell-panel-background: ${color};
        `;
        style.cssText = color ? `
          ${fill}
          --color-surface: ${color};
          ${readableText(mode ? `var(--cx-macos-material, ${color})` : color)}
        ` : "";
      }
    }

    // ========== 6. Color palette ==========
    const clampUnit = (value) => Math.min(1, Math.max(0, value));

    function hexToHsv(hex) {
      const [red, green, blue] = hexChannels(hex);
      const max = Math.max(red, green, blue);
      const range = max - Math.min(red, green, blue);
      let hue = 0;
      if (range) {
        if (max === red) hue = (green - blue) / range;
        else if (max === green) hue = 2 + (blue - red) / range;
        else hue = 4 + (red - green) / range;
      }
      return [(hue * 60 + 360) % 360, max ? range / max : 0, max];
    }

    function hsvToHex([hue, saturation, value]) {
      const chroma = value * saturation;
      const sector = hue / 60;
      const second = chroma * (1 - Math.abs(sector % 2 - 1));
      const channels = [[chroma, second, 0], [second, chroma, 0], [0, chroma, second],
        [0, second, chroma], [second, 0, chroma], [chroma, 0, second]][Math.floor(sector) % 6];
      return `#${channels.map((channel) => Math.round((channel + value - chroma) * 255)
        .toString(16).padStart(2, "0")).join("")}`;
    }

    function createPalette(trigger, preview, commit) {
      const popup = element("div", { className: "cx-color-palette", popover: "auto", role: "group" });
      trigger.popoverTargetElement = popup;
      let hsv = [0, 0, 0];
      const drag = pointerDrag();

      function paint() {
        const [hue, saturation, value] = hsv;
        const color = hsvToHex(hsv);
        popup.style.setProperty("--cx-palette-hue", `hsl(${hue} 100% 50%)`);
        popup.style.setProperty("--cx-palette-color", color);
        popup.style.setProperty("--cx-palette-x", `${saturation * 100}%`);
        popup.style.setProperty("--cx-palette-y", `${(1 - value) * 100}%`);
        popup.style.setProperty("--cx-palette-hue-x", `${hue / 3.6}%`);
        const level = Math.round(saturation * 100);
        const light = Math.round(value * 100);
        area.ariaValueNow = String(level);
        area.ariaValueText = local(`饱和度 ${level}%，亮度 ${light}%`, `Saturation ${level}%, brightness ${light}%`);
        strip.ariaValueNow = String(Math.round(hue));
        return color;
      }

      function apply(previous) {
        const color = paint();
        preview(color);
        if (previous !== color) commit(color);
      }

      function control(className, maximum, move, step) {
        const slider = element("div", { className, tabIndex: 0, role: "slider",
          ariaValueMin: "0", ariaValueMax: String(maximum) });
        function point(event) {
          const rect = slider.getBoundingClientRect();
          const x = clampUnit((event.clientX - rect.left) / rect.width);
          const y = clampUnit((event.clientY - rect.top) / slider.clientHeight);
          move(x, y);
        }
        const track = (event) => { point(event); preview(paint()); };
        drag.bind(slider, () => {
          if (trigger.disabled) return;
          const previous = [...hsv];
          return {
            begin: track,
            move: track,
            end(event) { point(event); apply(hsvToHex(previous)); },
            cancel() { hsv = previous; preview(paint()); },
          };
        });
        slider.addEventListener("keydown", (event) => {
          const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
          if (!direction || trigger.disabled || drag.active) return;
          event.preventDefault();
          event.stopPropagation();
          const previous = hsvToHex(hsv);
          step(...direction);
          apply(previous);
        });
        return slider;
      }

      const area = control("cx-color-palette__area", 100,
        (saturation, y) => { hsv[1] = saturation; hsv[2] = 1 - y; },
        (x, y) => { hsv[1] = clampUnit(hsv[1] + x * .05); hsv[2] = clampUnit(hsv[2] + y * .05); });
      const strip = control("cx-color-palette__hue", 360,
        (x) => { hsv[0] = x * 360; },
        (x, y) => { hsv[0] = Math.min(360, Math.max(0, hsv[0] + (x + y) * 5)); });
      popup.append(area, strip);
      localize(() => {
        popup.ariaLabel = local("选色", "Color picker");
        area.ariaLabel = local("饱和度和亮度", "Saturation and brightness");
        strip.ariaLabel = local("色相", "Hue");
        paint();
      });
      popup.addEventListener("beforetoggle", (event) => { if (event.newState === "closed") drag.cancel(); });

      return {
        popup,
        setColor(color) {
          if (hsvToHex(hsv) !== color) hsv = hexToHsv(color);
          paint();
        },
        isDragging: () => drag.active,
      };
    }

    // ========== 7. Native Appearance settings ==========
    const fields = panels.map(({ key, label, description }) => {
      const id = `cx-ui-${key}`;
      const help = element("div", { id: `${id}-description` });
      const status = element("div", { role: "status" });
      const caption = element("label", { htmlFor: id });
      const labelText = element("div", {}, caption, help, status);
      const labelArea = element("div", {}, labelText);
      const picker = element("button", { id, type: "button", className: "cx-panel-colors__trigger" });
      const swatch = element("span", { className: "cx-panel-colors__swatch", ariaHidden: "true" });
      const hex = element("input", { type: "text", maxLength: 7, spellcheck: false });
      for (const input of [picker, hex]) input.setAttribute("aria-describedby", help.id);
      const palette = createPalette(picker, showColor, updateColor);
      const colorField = element("div", { className: "cx-panel-colors__field" }, picker, swatch, hex, palette.popup);
      const reset = element("button", { type: "button", className: "cx-panel-colors__reset" });
      const controls = element("div", {}, reset, colorField);
      const row = element("div", {}, labelArea, controls);
      let saving = false;
      let notice;

      function showNotice(message) {
        notice = message;
        status.textContent = notice ? local(...notice) : "";
      }

      localize(() => {
        const [zh, en] = label;
        caption.textContent = local(zh, en);
        help.textContent = local(...description);
        if (key === "windowColor") hex.placeholder = local("默认", "Default");
        hex.ariaLabel = local(`${zh}的十六进制颜色`, `${en} hex color`);
        reset.textContent = local("恢复默认", "Reset to default");
        reset.ariaLabel = local(`恢复${zh}的默认颜色`, `Reset ${en} color`);
        showNotice(notice);
      });

      function showColor(color) {
        picker.value = hex.value = color;
        swatch.style.backgroundColor = color;
      }

      function refresh() {
        if (saving || palette.isDragging()) return;
        const color = panelColor(panelSettings, key);
        const theme = getComputedStyle(document.documentElement).getPropertyValue("--color-surface").trim();
        showColor(color ?? normalizeColor(theme) ?? "#808080");
        palette.setColor(picker.value);
        if (key === "windowColor" && color === null) hex.value = "";
        picker.disabled = hex.disabled = reset.disabled = false;
        reset.hidden = color === null;
      }

      async function updateColor(color) {
        saving = picker.disabled = hex.disabled = reset.disabled = true;
        showNotice();
        try {
          await saveAppearance({ [panelColorKey(key)]: color });
        } catch {
          showNotice(["颜色保存失败，请重试。", "Could not save the color. Try again."]);
        } finally {
          saving = false;
          refresh();
        }
      }

      hex.addEventListener("change", () => {
        const color = normalizeColor(`#${hex.value.trim().replace(/^#/, "")}`);
        if (color && color !== panelColor(panelSettings, key)) {
          updateColor(color);
        } else {
          refresh();
          showNotice(color ? undefined : ["请输入六位十六进制颜色。", "Enter a six-digit hex color."]);
        }
      });
      hex.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        hex.blur();
      });
      reset.addEventListener("click", () => updateColor(null));

      function matchLayout(reference) {
        const [nativeLabel, nativeControls] = reference.children;
        const nativeText = nativeLabel?.firstElementChild;
        for (const [node, sample, base] of [
          [row, reference, "cx-panel-colors__row"], [labelArea, nativeLabel], [labelText, nativeText],
          [caption, nativeText?.firstElementChild], [help, nativeText?.children[1]], [status, nativeText?.children[1]],
          [controls, nativeControls], [colorField, nativeControls?.firstElementChild, "cx-panel-colors__field"],
          [hex, nativeControls?.querySelector("input")],
        ]) node.className = [base, sample?.className].filter(Boolean).join(" ");
      }

      return { row, refresh, matchLayout };
    });

    // ========== 8. Custom themes in the native theme picker ==========
    async function saveAppearance(patch) {
      const values = await persist(patch);
      if (values && !api.signal.aborted) applyPanelColors(values);
    }

    const themeName = ["island 毛玻璃", "Island Frosted Glass"];
    const themeChoice = element("button");
    const themeDisplay = element("span");
    localize(() => { themeDisplay.textContent = local(...themeName); });
    const themeStatus = element("div", { className: "cx-theme-status", role: "status" });
    const themePopup = element("div", { id: "cx-custom-theme-menu", popover: "manual", role: "menu" },
      themeChoice, themeStatus);
    const themeGroup = element("button", { id: "cx-custom-themes", ariaHasPopup: "menu", ariaExpanded: "false",
      className: "cx-theme-option cx-theme-group" });
    themeGroup.setAttribute("aria-controls", "cx-custom-theme-menu");
    themePopup.setAttribute("aria-labelledby", themeGroup.id);
    const customThemes = element("div", { role: "none" }, themeGroup, themePopup);
    for (const [button, role, label, adornment] of [
      [themeGroup, "menuitem", ["自定义主题", "Custom themes"], "›"],
      [themeChoice, "menuitemradio", themeName, "✓"],
    ]) {
      Object.assign(button, { type: "button", tabIndex: -1, role });
      const text = element("span");
      localize(() => { text.textContent = local(...label); });
      button.append(
        element("span", { className: "cx-theme-badge", textContent: "Aa", ariaHidden: "true" }), text,
        element("span", { className: "cx-theme-trailing", textContent: adornment, ariaHidden: "true" }),
      );
    }

    let themeMenu;
    let nativeThemeLabel;
    let selectingTheme = false;
    localize(() => {
      if (themeStatus.textContent) {
        themeStatus.textContent = local("主题保存失败，请重试。", "Could not save the theme. Try again.");
      }
    });
    const markedThemeMenus = new Set();
    const menuItem = '[role="menuitem"], [role="menuitemradio"]';
    const visibleMenuItems = (menu) => [...menu.querySelectorAll(menuItem)]
      .filter((item) => item.closest('[role="menu"]') === menu && item !== themeGroup &&
        item.getAttribute("aria-disabled") !== "true" && item.getClientRects().length);
    const inThemeMenu = (menu) => menu && themeMenu && (menu === themeMenu ||
      themeMenu.contains(document.getElementById(menu.getAttribute("aria-labelledby") ?? "")));
    const sendMenuKey = (menu, key) => menu.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

    function closeCustomThemes() {
      if (themePopup.matches(":popover-open")) themePopup.hidePopover();
      themeGroup.setAttribute("aria-expanded", "false");
    }

    function openCustomThemes(focusChoice) {
      for (const menu of markedThemeMenus) {
        if (menu !== themeMenu && menu.isConnected) {
          sendMenuKey(menu, themeMenu.dir === "rtl" ? "ArrowRight" : "ArrowLeft");
        }
      }
      if (!themePopup.matches(":popover-open")) themePopup.showPopover();
      themeGroup.setAttribute("aria-expanded", "true");
      (focusChoice ? themeChoice : themeGroup).focus({ preventScroll: true });
    }
    themeGroup.addEventListener("pointerenter", (event) => {
      if (event.pointerType === "mouse") openCustomThemes(false);
    });
    themeGroup.addEventListener("click", () => openCustomThemes(true));
    themeChoice.addEventListener("click", async () => {
      if (selectingTheme) return;
      selectingTheme = true;
      themeStatus.textContent = "";
      try {
        if (!appearanceMode) await saveAppearance({ macosMode: true });
        closeCustomThemes();
        if (themeMenu?.isConnected) sendMenuKey(themeMenu, "Escape");
      } catch {
        themeStatus.textContent = local("主题保存失败，请重试。", "Could not save the theme. Try again.");
      } finally {
        selectingTheme = false;
      }
    });

    document.addEventListener("pointerover", (event) => {
      if (!themeMenu?.contains(event.target) || customThemes.contains(event.target)) return;
      if (event.target.closest(menuItem)) closeCustomThemes();
    }, { signal: api.signal });
    document.addEventListener("menu.itemSelect", (event) => {
      if ((appearanceMode || selectingTheme) && event.target.matches('[role="menuitemradio"]') &&
          !themePopup.contains(event.target) && inThemeMenu(event.target.closest('[role="menu"]'))) {
        saveAppearance({ macosMode: false }).catch((error) => console.warn("Could not switch appearance theme", error));
      }
    }, { capture: true, signal: api.signal });
    document.addEventListener("keydown", (event) => {
      if (!themeMenu?.contains(event.target)) return;
      const items = visibleMenuItems(themeMenu);
      const item = event.target.closest(menuItem);
      const openKey = themeMenu.dir === "rtl" ? "ArrowLeft" : "ArrowRight";
      const closeKey = openKey === "ArrowLeft" ? "ArrowRight" : "ArrowLeft";
      let next;
      if (item === themeGroup) {
        if (event.key === openKey || event.key === "Enter" || event.key === " ") next = () => openCustomThemes(true);
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          next = () => {
            closeCustomThemes();
            (event.key === "ArrowUp" ? items.at(-1) : items[0])?.focus();
          };
        }
      } else if (themePopup.contains(event.target)) {
        if (event.key === closeKey || event.key === "Escape") {
          next = () => { closeCustomThemes(); themeGroup.focus(); };
        }
        if (event.key === "Enter" || event.key === " ") next = () => item?.click();
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) next = () => themeChoice.focus();
      } else if (item?.closest('[role="menu"]') === themeMenu &&
                 ((item === items.at(-1) && event.key === "ArrowDown") || event.key === "End")) {
        next = () => themeGroup.focus();
      }
      if (next) {
        event.preventDefault();
        event.stopImmediatePropagation();
        next();
      }
    }, { capture: true, signal: api.signal });

    function syncThemeChooser(visible) {
      const trigger = visible ? findVisible('[data-settings-search-entry="appearance-theme"] button[aria-haspopup="menu"]') : undefined;
      const label = trigger?.querySelector(".truncate") ?? null;
      if (label !== nativeThemeLabel) {
        if (nativeThemeLabel) api.dom.unmark(nativeThemeLabel, "native-theme-label");
        themeDisplay.remove();
        nativeThemeLabel = label;
        if (label) {
          themeDisplay.className = `cx-theme-display ${label.className}`;
          api.dom.mark(label, "native-theme-label");
          api.dom.mount(themeDisplay, label, "after");
        }
      }
      const controlled = trigger && document.getElementById(trigger.getAttribute("aria-controls") ?? "");
      const menu = controlled?.matches('[role="menu"]') ? controlled : null;
      if (menu !== themeMenu) {
        closeCustomThemes();
        customThemes.remove();
        themeMenu = menu;
      }
      if (themeMenu && !customThemes.isConnected) {
        const codexGroup = visibleMenuItems(themeMenu).find((item) => item.getAttribute("aria-haspopup") === "menu");
        if (!codexGroup) return;
        themeGroup.className = `${codexGroup.className} cx-theme-option cx-theme-group`;
        const radio = visibleMenuItems(themeMenu).find((item) => item.getAttribute("role") === "menuitemradio");
        const { fontSize, lineHeight } = getComputedStyle(radio?.querySelector(".truncate") ?? radio ?? codexGroup);
        for (const button of [themeGroup, themeChoice]) {
          button.style.fontSize = fontSize;
          button.style.lineHeight = lineHeight;
        }
        themeChoice.className = `${radio?.className ?? ""} cx-theme-option cx-theme-choice`;
        themePopup.className = `${themeMenu.className} cx-theme-popup`;
        api.dom.mount(customThemes, codexGroup, "after");
      }
      for (const menu of markedThemeMenus) {
        if (!menu.isConnected || !inThemeMenu(menu)) {
          api.dom.unmark(menu, "native-theme-menu");
          markedThemeMenus.delete(menu);
        }
      }
      if (themeMenu) {
        for (const menu of document.querySelectorAll('[role="menu"]')) {
          if (menu !== themePopup && inThemeMenu(menu) && !markedThemeMenus.has(menu)) {
            api.dom.mark(menu, "native-theme-menu");
            markedThemeMenus.add(menu);
          }
        }
      }
    }

    function syncAppearance() {
      const foreground = findVisible('[data-settings-search-entry="appearance-foreground-color"]');
      syncThemeChooser(Boolean(foreground));
      if (!foreground?.children[0]?.firstElementChild || !foreground.children[1]?.firstElementChild) {
        for (const { row } of fields) row.remove();
        return;
      }
      const rowHeight = `${foreground.offsetHeight}px`;
      let anchor = foreground;
      for (const { row, refresh, matchLayout } of fields) {
        if (row.previousElementSibling !== anchor) {
          matchLayout(foreground);
          api.dom.mount(row, anchor, "after");
          refresh();
        }
        if (row.style.minBlockSize !== rowHeight) row.style.minBlockSize = rowHeight;
        anchor = row;
      }
    }

    void installCliInstructions(api, language);

    applyPanelColors(settings);
    function refreshColors(values = panelSettings) {
      applyPanelColors(values);
      for (const { row, refresh } of fields) if (row.isConnected) refresh();
    }
    systemTheme.addEventListener("change", () => {
      if (appearanceMode) refreshColors();
      else applyPanelColors(panelSettings);
    }, { signal: api.signal });
    titlebar?.addEventListener("geometrychange", () => applyPanelColors(panelSettings), { signal: api.signal });
    api.storage.onChange(refreshColors);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    mutations.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "data-settings-search-entry",
        "data-app-shell-active-page",
        "data-app-shell-header-toolbar",
        "data-app-shell-main-content-layout",
        "data-app-shell-main-pane",
        "data-app-shell-sidebar-open",
        "data-app-shell-tabs",
        "data-app-shell-trailing-sidebar-visible",
        "aria-hidden",
        "aria-pressed",
        "hidden",
        "inert",
      ],
    });
    mutations.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "lang"] });
    window.addEventListener("resize", schedule, { signal: api.signal });
    sync();
  },
});

async function installCliInstructions(api, language) {
  const entry = [...document.querySelectorAll('script[type="module"][src]')].at(-1);
  if (!entry || new URL(entry.src).protocol !== window.location.protocol) return;

  try {
    const { __webpack_require__: runtime } = await import(entry.src);
    const modules = Object.values(runtime?.c ?? {}).map(({ exports }) => exports);
    const react = modules.find((module) => ["createElement", "createContext", "useContext", "useEffect",
      "useRef", "useState", "useSyncExternalStore"].every((name) => typeof module?.[name] === "function"));
    const jsx = modules.find((module) => typeof module?.jsx === "function" && typeof module.jsxs === "function" &&
      Object.getOwnPropertyDescriptor(module, "jsx")?.writable);
    if (react && jsx && !api.signal.aborted) bindCliInstructions(api, language, react, jsx);
  } catch (error) {
    console.warn("Island could not connect to the native instructions editor", error);
  }
}

function bindCliInstructions(api, language, react, jsx) {
  const { createElement: h, createContext, Fragment, useContext, useEffect, useRef, useState, useSyncExternalStore } = react;
  const context = createContext(null);
  const inspected = new WeakMap();
  const wrappers = new WeakMap();
  const messages = {
    conflict: ["文件已在别处修改。请保留草稿，重新打开编辑器。", "The file changed elsewhere. Keep your draft and reopen the editor."],
    codexMissing: ["此主机没有 Codex 的全局 AGENTS.md。", "No global Codex AGENTS.md on this host."],
    codexEmpty: ["Codex 的全局 AGENTS.md 是空的。", "The global Codex AGENTS.md is empty."],
    invalidSyncBlock: ["同步标记不完整，请检查指令文件。", "Check the Island sync markers in the instructions files."],
    hostChanged: ["主机连接已变更，请重新打开编辑器。", "The host connection changed. Reopen the editor."],
    alreadyShared: ["已共用同一个指令文件。", "Already sharing the same file."],
    synced: ["已同步。", "Synced."],
    failed: ["无法完成指令文件操作，请重试。", "Could not complete the instructions file operation. Try again."],
  };

  async function installedClis(hostId, manager) {
    const cached = window.__codexhostRendererBindingProbeV1?.installedHarnesses?.(hostId) ?? inspected.get(manager);
    if (cached != null) return cached;

    const { plugins } = await manager.sendRequest("codexhost/harness/plugins/list", {});
    const results = await Promise.allSettled(plugins
      .filter(({ id, kind }) => id !== "codex" && kind !== "usage")
      .map(async ({ id, name }) => {
        const { status } = await manager.sendRequest("codexhost/harness/inspect", {
          harnessId: id, purpose: "availability",
        });
        if (!status) throw new Error("CodexHost did not report CLI availability");
        return status === "notInstalled" ? null : { id, name };
      }));
    const failed = results.filter(({ status }) => status === "rejected");
    if (failed.length && failed.length === results.length) throw failed[0].reason;
    const installed = results.flatMap((result) => result.status === "fulfilled" && result.value ? [result.value] : []);
    if (!failed.length) inspected.set(manager, installed);
    return installed;
  }

  function Editor({ native, props }) {
    const { hostId } = props;
    const chinese = useSyncExternalStore(language.subscribe, language.getSnapshot);
    const label = (zh, en) => chinese ? zh : en;
    const route = () => window.__codexhostHostRoutingV1?.forHost(hostId)?.manager;
    const manager = route();
    const [options, setOptions] = useState(null);
    const [selected, setSelected] = useState("codex");
    const [file, setFile] = useState(null);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState(null);
    const mounted = useRef(false);
    const pending = useRef(false);
    const thirdParty = selected !== "codex";
    const isOpen = () => mounted.current && !api.signal.aborted;

    function showError(error) {
      const detail = error?.message ?? String(error);
      setStatus(Object.hasOwn(messages, detail) ? { message: detail } : { message: "failed", detail });
    }

    async function invoke(operation, params) {
      const method = `instructions.${operation}`;
      if (hostId === "local") return api.backend.invoke(method, params);
      const { result } = await manager.sendRequest("codexhost/extensions/backend/invoke", {
        id: "codexhost-chat-width", method, params,
      });
      return result;
    }

    useEffect(() => {
      mounted.current = true;
      let active = true;
      const isCurrent = () => active && isOpen() && manager === route();
      if (manager && !api.signal.aborted) void Promise.all([
        installedClis(hostId, manager), invoke("profiles"),
      ]).then(([installed, profiles]) => {
        if (!isCurrent()) return;
        const clis = installed.filter(({ id }) => id !== "codex")
          .map((cli) => ({ ...cli, editable: profiles.includes(cli.id) }));
        setOptions({ manager, clis });
      }).catch((error) => {
        if (isCurrent()) showError(error);
      });
      return () => { active = false; mounted.current = false; };
    }, [hostId, manager]);

    function select(cli) {
      if (pending.current || cli === selected) return;
      setSelected(cli);
      if (cli === "codex") setStatus(null);
      else void run("read", { cli });
    }

    async function run(method, { cli = selected, text, onSuccess, onError } = {}) {
      const reading = method === "read";
      if (pending.current || !isOpen() || (!reading && !file)) return;
      pending.current = true;
      setBusy(true);
      setStatus(null);
      if (reading) setFile(null);

      const checkHost = () => {
        if (!options || options.manager !== route()) throw new Error("hostChanged");
      };
      try {
        checkHost();
        const params = { cli };
        if (!reading) params.revision = file.revision;
        if (method === "save") params.text = text;
        const result = await invoke(method, params);
        if (!isOpen()) return;
        checkHost();
        const problem = Object.keys(messages).find((key) => result[key]);
        if (problem) throw new Error(problem);
        if (!result.alreadyShared) setFile(result);
        if (method === "sync") setStatus({ message: result.alreadyShared ? "alreadyShared" : "synced" });
        onSuccess?.();
      } catch (error) {
        if (isOpen()) {
          showError(error);
          onError?.(error);
        }
      } finally {
        pending.current = false;
        if (isOpen()) setBusy(false);
      }
    }

    const clis = options?.manager === manager ? options?.clis : undefined;
    const statusText = status ? label(...messages[status.message]) : "";
    const toolbar = (source, dirty) => h(Fragment, null,
      statusText && h("span", { className: "island-instructions-status", role: "status", title: status.detail ?? statusText }, statusText),
      thirdParty && h(source.type, {
        type: "button", disabled: busy || dirty || !file, onClick: () => void run("sync"),
      }, label("同步", "Sync")),
      h("select", {
        className: "island-instructions-select",
        "aria-label": label("指令文件", "Instructions file"),
        value: selected,
        disabled: busy || dirty || !clis?.some(({ editable }) => editable),
        onChange: (event) => select(event.target.value),
      }, h("option", { value: "codex" }, "Codex"), clis?.map(({ id, name, editable }) =>
        h("option", { key: id, value: id, disabled: !editable }, name))),
      source,
    );
    const nativeProps = thirdParty ? {
      contents: file?.text, isFetching: false,
      hasOverride: false,
      hasError: !file && Boolean(status),
      isSaving: busy && Boolean(file),
      maxBytes: 128 * 1024,
      refetch: () => void run("read"),
      onSave: (text, callbacks) => void run("save", { text, ...callbacks }),
    } : null;
    return h(context.Provider, { value: toolbar }, h(native, { ...props, ...nativeProps, key: selected }));
  }

  function Document({ native, props }) {
    const toolbar = useContext(context);
    return h(native, toolbar ? { ...props, toolbarActions: toolbar(props.toolbarActions, props.dirty) } : props);
  }

  // Extend only the native AGENTS.md editor and its own document toolbar.
  const original = jsx.jsx;
  function withCliInstructions(type, props, ...rest) {
    let component;
    if (typeof type === "function" && typeof props?.onClose === "function" && !api.signal.aborted) {
      if (props.kind === "agents-md" && typeof props.onSave === "function" &&
          (props.hostId === "local" || typeof props.hostId === "string" && props.hostId.startsWith("remote-ssh"))) {
        component = Editor;
      } else if (props.layout === "document" && props.title?.props?.id === "settings.personalization.agents.fileTitle" &&
          typeof props.dirty === "boolean" && props.toolbarActions?.type) {
        component = Document;
      }
      if (component && !wrappers.has(type)) {
        const supported = component !== Editor || type.toString().includes("markdownFileEditor.mode.viewSource");
        wrappers.set(type, supported ? ({ props }) => h(component, { native: type, props }) : null);
      }
    }
    const wrapper = component && wrappers.get(type);
    return original.call(this, wrapper ?? type, wrapper ? { props } : props, ...rest);
  }
  jsx.jsx = withCliInstructions;
  api.track(() => {
    if (jsx.jsx === withCliInstructions) jsx.jsx = original;
  });
}
