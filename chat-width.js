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
    let drag;
    let frame;
    let save = Promise.resolve();

    const sheet = new CSSStyleSheet();
    sheet.replaceSync("[data-cx-codexhost-chat-width-timeline] {}");
    const layout = sheet.cssRules[0].style;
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
        handle.toggleAttribute("data-dragging", Boolean(drag));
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
    function positionLines(event) {
      const y = event.clientY - event.currentTarget.getBoundingClientRect().top;
      for (const handle of handles) handle.style.setProperty("--cx-chat-width-pointer-y", `${y}px`);
    }

    const handles = ["left", "right"].map((edge) => {
      const direction = edge === "left" ? -1 : 1;
      const handle = document.createElement("button");
      handle.type = "button";
      handle.className = "cx-chat-width-handle";
      handle.setAttribute("role", "separator");
      localize(() => {
        handle.title = local("拖动调整对话宽度，双击恢复默认", "Drag to resize, double-click to reset");
        handle.setAttribute("aria-label", local("调整对话宽度", "Resize conversation"));
      });
      handle.setAttribute("aria-orientation", "vertical");
      handle.setAttribute("aria-valuemin", String(minWidth));

      handle.addEventListener("pointerenter", positionLines);
      handle.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || drag) return;
        event.preventDefault();
        handle.focus({ preventScroll: true });
        handle.setPointerCapture(event.pointerId);
        positionLines(event);
        drag = { id: event.pointerId, x: event.clientX, start: backdrop.offsetWidth, previous: width };
        update();
      });
      handle.addEventListener("pointermove", (event) => {
        positionLines(event);
        if (drag?.id !== event.pointerId || event.clientX === drag.x && width === drag.previous) return;
        width = clamp(drag.start + (event.clientX - drag.x) * direction * 2);
        update();
      });
      handle.addEventListener("pointerup", (event) => {
        if (drag?.id !== event.pointerId) return;
        if (width !== drag.previous) persist({ width });
        drag = undefined;
        update();
      });
      handle.addEventListener("lostpointercapture", (event) => {
        if (drag?.id !== event.pointerId) return;
        width = drag.previous;
        drag = undefined;
        update();
      });
      handle.addEventListener("dblclick", () => {
        width = null;
        update();
        persist({ width });
      });
      handle.addEventListener("keydown", (event) => {
        if (!["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) return;
        event.preventDefault();
        const delta = event.key === "ArrowLeft" ? -32 : 32;
        width = event.key === "Home" ? null : clamp(backdrop.offsetWidth + delta * direction);
        update();
        persist({ width });
      });
      return handle;
    });

    // ========== 3. Follow the active view ==========
    function sync() {
      frame = undefined;
      const next = [...document.querySelectorAll("[data-thread-composer-backdrop]")].find((node) =>
        node.offsetWidth && node.closest("[data-app-shell-main-surface]") &&
        node.closest("[data-app-action-timeline-scroll]"));
      const nextSurface = next?.closest("[data-app-shell-main-surface]");
      if (next !== backdrop || (nextSurface && !nextSurface.contains(handles[0]))) {
        const nextTimeline = next?.closest("[data-app-action-timeline-scroll]");
        if (drag && nextTimeline !== timeline) {
          width = drag.previous;
          drag = undefined;
        }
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
      if (appearanceMode === "macos" && changes.some((change) => change.attributeName === "data-theme")) {
        refreshFrostedColors();
      }
      schedule();
    });
    api.track(() => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      languageListeners.clear();
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((entry) => entry !== sheet);
    });
    // ========== 4. Independent window and panel colors ==========
    const panels = [
      {
        key: "windowColor",
        label: { en: "Window background", "zh-CN": "窗口底色" },
        description: ["设置菜单栏和最左侧导航栏后方的颜色", "Set the background behind the menu bar and navigation rail"],
        selector: "[data-app-shell-frame]",
      },
      {
        key: "sidebarColor",
        label: { en: "Conversation list", "zh-CN": "左侧会话栏" },
        description: ["设置会话和项目列表的背景色", "Set the background behind conversations and projects"],
        selector: "[data-sidebar-navigation-root] [data-slate-sidebar-content]",
      },
      {
        key: "conversationColor",
        label: { en: "Conversation", "zh-CN": "中间对话区" },
        description: ["设置消息和输入框周围的背景色", "Set the background around messages and the composer"],
        selector: "[data-app-shell-main-content-layout]",
      },
      {
        key: "rightPanelColor",
        label: { en: "Right panel", "zh-CN": "右侧面板" },
        description: ["设置右侧标签页区域的背景色", "Set the background of the tabs on the right"],
        selector: "[data-app-shell-tabs]",
      },
    ].map((panel) => {
      const index = sheet.insertRule(`${panel.selector} {}`, sheet.cssRules.length);
      return { ...panel, style: sheet.cssRules[index].style };
    });
    const windowNavigation = sheet.insertRule(`
      [data-app-shell-frame] > :has(> [role="menubar"]),
      [data-app-shell-frame] [data-app-navigation-rail] {}
    `, sheet.cssRules.length);
    const windowNavigationStyle = sheet.cssRules[windowNavigation].style;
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
      for (const { key, style } of panels) {
        const color = panelColor(values, key);
        if (key !== "windowColor") {
          const readableColor = mode ? `var(--cx-macos-material, ${color})` : color;
          const fill = mode ? `--cx-macos-${key}: ${color};` : `
            background-color: ${color};
            --app-shell-panel-background: ${color};
          `;
          style.cssText = color ? `
            ${fill}
            --color-surface: ${color};
            ${readableText(readableColor)}
          ` : "";
          continue;
        }
        // The native caption buttons keep their system-colored symbols.
        if (keepControlBackdrop) {
          const fill = `linear-gradient(${windowFill}, ${windowFill})`;
          style.cssText = `
            background-color: transparent;
            ${mode ? "--cx-island-frame-image" : "background-image"}: ${fill}, ${fill};
            background-repeat: no-repeat;
            background-position: env(titlebar-area-x, 0px) top, left bottom;
            background-size: env(titlebar-area-width, 100%) env(titlebar-area-height, 0px),
              100% calc(100% - env(titlebar-area-height, 0px));
          `;
          continue;
        }
        style.cssText = windowFill ? `background-color: ${windowFill};` : "";
      }
    }

    // ========== 5. Color palette ==========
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
      const popup = document.createElement("div");
      popup.className = "cx-color-palette";
      popup.popover = "auto";
      popup.setAttribute("role", "group");
      trigger.popoverTargetElement = popup;
      let hsv = [0, 0, 0];
      let drag;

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
        area.setAttribute("aria-valuenow", String(level));
        area.setAttribute("aria-valuetext", local(`饱和度 ${level}%，亮度 ${light}%`, `Saturation ${level}%, brightness ${light}%`));
        strip.setAttribute("aria-valuenow", String(Math.round(hue)));
        return color;
      }

      function cancel(event) {
        if (!drag || (event.pointerId !== undefined && drag.id !== event.pointerId)) return;
        hsv = drag.previous;
        drag = undefined;
        preview(paint());
      }

      function control(className, maximum, move, step) {
        const element = document.createElement("div");
        element.className = className;
        element.tabIndex = 0;
        element.setAttribute("role", "slider");
        element.setAttribute("aria-valuemin", "0");
        element.setAttribute("aria-valuemax", String(maximum));

        function track(event) {
          const rect = element.getBoundingClientRect();
          const x = clampUnit((event.clientX - rect.left) / rect.width);
          const y = clampUnit((event.clientY - rect.top) / element.clientHeight);
          move(x, y);
          const color = paint();
          preview(color);
          return color;
        }

        element.addEventListener("pointerdown", (event) => {
          if (event.button !== 0 || trigger.disabled || drag) return;
          drag = { id: event.pointerId, previous: [...hsv] };
          element.setPointerCapture(event.pointerId);
          track(event);
        });
        element.addEventListener("pointermove", (event) => {
          if (drag?.id === event.pointerId) track(event);
        });
        element.addEventListener("pointerup", (event) => {
          if (drag?.id !== event.pointerId) return;
          const color = track(event);
          const previous = hsvToHex(drag.previous);
          drag = undefined;
          if (previous !== color) commit(color);
        });
        element.addEventListener("lostpointercapture", cancel);
        element.addEventListener("keydown", (event) => {
          const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
          if (!direction || trigger.disabled || drag) return;
          event.preventDefault();
          event.stopPropagation();
          const previous = hsvToHex(hsv);
          step(...direction);
          const color = paint();
          preview(color);
          if (previous !== color) commit(color);
        });
        return element;
      }

      const area = control("cx-color-palette__area", 100,
        (saturation, y) => { hsv[1] = saturation; hsv[2] = 1 - y; },
        (x, y) => { hsv[1] = clampUnit(hsv[1] + x * .05); hsv[2] = clampUnit(hsv[2] + y * .05); });
      const strip = control("cx-color-palette__hue", 360,
        (x) => { hsv[0] = x * 360; },
        (x, y) => { hsv[0] = Math.min(360, Math.max(0, hsv[0] + (x + y) * 5)); });
      popup.append(area, strip);
      localize(() => {
        popup.setAttribute("aria-label", local("选色", "Color picker"));
        area.setAttribute("aria-label", local("饱和度和亮度", "Saturation and brightness"));
        strip.setAttribute("aria-label", local("色相", "Hue"));
        paint();
      });
      popup.addEventListener("beforetoggle", (event) => { if (event.newState === "closed") cancel(event); });

      return {
        popup,
        setColor(color) {
          if (hsvToHex(hsv) !== color) hsv = hexToHsv(color);
          paint();
        },
        isDragging: () => Boolean(drag),
      };
    }

    // ========== 6. Native Appearance settings ==========
    function createSettingsRow(key, control) {
      const row = document.createElement("div");
      const labelArea = document.createElement("div");
      const labelText = document.createElement("div");
      const caption = document.createElement("label");
      const help = document.createElement("div");
      help.id = `cx-ui-${key}-description`;
      const status = document.createElement("div");
      status.setAttribute("role", "status");
      labelText.append(caption, help, status);
      labelArea.append(labelText);
      control.id = `cx-ui-${key}`;
      control.setAttribute("aria-describedby", help.id);
      caption.htmlFor = control.id;
      const controls = document.createElement("div");
      row.append(labelArea, controls);

      function matchRow(reference) {
        const [nativeLabel, nativeControls] = reference.children;
        const nativeText = nativeLabel?.firstElementChild;
        row.className = `cx-panel-colors__row ${reference.className}`;
        labelArea.className = nativeLabel?.className ?? "";
        labelText.className = nativeText?.className ?? "";
        caption.className = nativeText?.firstElementChild?.className ?? "";
        help.className = status.className = nativeText?.children[1]?.className ?? "";
        controls.className = nativeControls?.className ?? "";
        return nativeControls;
      }

      return { row, controls, status, caption, help, matchRow };
    }

    const fields = panels.map(({ key, label, description }) => {
      const picker = document.createElement("button");
      picker.type = "button";
      picker.className = "cx-panel-colors__trigger";
      const { row, controls, status, caption, help, matchRow } = createSettingsRow(key, picker);
      const swatch = document.createElement("span");
      swatch.className = "cx-panel-colors__swatch";
      swatch.setAttribute("aria-hidden", "true");

      const hex = document.createElement("input");
      hex.type = "text";
      hex.maxLength = 7;
      hex.spellcheck = false;
      hex.setAttribute("aria-describedby", help.id);
      const colorField = document.createElement("div");
      colorField.className = "cx-panel-colors__field";
      const palette = createPalette(picker, showColor, updateColor);
      colorField.append(picker, swatch, hex, palette.popup);

      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "cx-panel-colors__reset";
      let saving = false;
      let notice;

      function showNotice(message) {
        notice = message;
        status.textContent = notice ? local(...notice) : "";
      }

      localize(() => {
        caption.textContent = local(label["zh-CN"], label.en);
        help.textContent = local(...description);
        if (key === "windowColor") hex.placeholder = local("默认", "Default");
        hex.setAttribute("aria-label", local(`${label["zh-CN"]}的十六进制颜色`, `${label.en} hex color`));
        reset.textContent = local("恢复默认", "Reset to default");
        reset.setAttribute("aria-label", local(`恢复${label["zh-CN"]}的默认颜色`, `Reset ${label.en} color`));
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
          const values = await persist({ [panelColorKey(key)]: color });
          if (values && !api.signal.aborted) applyPanelColors(values);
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
      controls.append(reset, colorField);

      function matchLayout(reference) {
        const nativeControls = matchRow(reference);
        colorField.className = `cx-panel-colors__field ${nativeControls?.firstElementChild?.className ?? ""}`;
        hex.className = nativeControls?.querySelector("input")?.className ?? "";
      }

      return { row, refresh, matchLayout };
    });

    // ========== 7. Custom themes in the native theme picker ==========
    async function selectIsland(enabled) {
      const values = await persist({ macosMode: enabled });
      if (values && !api.signal.aborted) applyPanelColors(values);
    }

    const themeName = ["island 毛玻璃", "Island Frosted Glass"];
    const themeChoice = document.createElement("button");
    const themeDisplay = document.createElement("span");
    localize(() => { themeDisplay.textContent = local(...themeName); });
    const customThemes = document.createElement("div");
    customThemes.setAttribute("role", "none");
    const themeGroup = document.createElement("button");
    const themePopup = document.createElement("div");
    const themeStatus = document.createElement("div");
    themeStatus.className = "cx-theme-status";
    themeStatus.setAttribute("role", "status");
    themeGroup.id = "cx-custom-themes";
    themeGroup.setAttribute("aria-haspopup", "menu");
    themeGroup.setAttribute("aria-controls", "cx-custom-theme-menu");
    themeGroup.setAttribute("aria-expanded", "false");
    themePopup.id = "cx-custom-theme-menu";
    themePopup.setAttribute("popover", "manual");
    themePopup.setAttribute("role", "menu");
    themePopup.setAttribute("aria-labelledby", themeGroup.id);
    themeGroup.className = "cx-theme-option cx-theme-group";
    for (const [button, role, label, adornment] of [
      [themeGroup, "menuitem", ["自定义主题", "Custom themes"], "›"],
      [themeChoice, "menuitemradio", themeName, "✓"],
    ]) {
      button.type = "button";
      button.tabIndex = -1;
      button.setAttribute("role", role);
      const badge = document.createElement("span");
      const text = document.createElement("span");
      const trailing = document.createElement("span");
      badge.className = "cx-theme-badge";
      badge.textContent = "Aa";
      badge.setAttribute("aria-hidden", "true");
      localize(() => { text.textContent = local(...label); });
      trailing.className = "cx-theme-trailing";
      trailing.textContent = adornment;
      trailing.setAttribute("aria-hidden", "true");
      button.append(badge, text, trailing);
    }
    themePopup.append(themeChoice, themeStatus);
    customThemes.append(themeGroup, themePopup);

    let themeMenu;
    let nativeThemeLabel;
    let selectingTheme = false;
    localize(() => {
      if (themeStatus.textContent) {
        themeStatus.textContent = local("主题保存失败，请重试。", "Could not save the theme. Try again.");
      }
    });
    const markedThemeMenus = new Set();
    const visibleMenuItems = (menu) => [...menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')]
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
        if (appearanceMode !== "macos") await selectIsland(true);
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
      if (event.target.closest('[role="menuitem"], [role="menuitemradio"]')) closeCustomThemes();
    }, { signal: api.signal });
    document.addEventListener("menu.itemSelect", (event) => {
      if ((appearanceMode || selectingTheme) && event.target.matches('[role="menuitemradio"]') &&
          !themePopup.contains(event.target) && inThemeMenu(event.target.closest('[role="menu"]'))) {
        selectIsland(false).catch((error) => console.warn("Could not switch appearance theme", error));
      }
    }, { capture: true, signal: api.signal });
    document.addEventListener("keydown", (event) => {
      if (!themeMenu?.contains(event.target)) return;
      const items = visibleMenuItems(themeMenu);
      const item = event.target.closest('[role="menuitem"], [role="menuitemradio"]');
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
      const trigger = visible ? document.querySelector('[data-settings-search-entry="appearance-theme"] button[aria-haspopup="menu"]') : null;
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
      const menu = trigger && document.getElementById(trigger.getAttribute("aria-controls") ?? "");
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
        for (const menu of document.querySelectorAll('[data-radix-menu-content][role="menu"]')) {
          if (menu !== themePopup && inThemeMenu(menu) && !markedThemeMenus.has(menu)) {
            api.dom.mark(menu, "native-theme-menu");
            markedThemeMenus.add(menu);
          }
        }
      }
    }

    function syncAppearance() {
      const foreground = [...document.querySelectorAll('[data-settings-panel] [data-settings-search-entry="appearance-foreground-color"]')]
        .find((row) => row.getClientRects().length);
      syncThemeChooser(Boolean(foreground));
      if (!foreground) {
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
    const refreshWindow = () => applyPanelColors(panelSettings);
    function refreshFrostedColors() {
      refreshWindow();
      if (appearanceMode === "macos") {
        for (const { row, refresh } of fields) if (row.isConnected) refresh();
      }
    }
    systemTheme.addEventListener("change", refreshFrostedColors, { signal: api.signal });
    titlebar?.addEventListener("geometrychange", refreshWindow, { signal: api.signal });
    api.storage.onChange((values) => {
      applyPanelColors(values);
      for (const { row, refresh } of fields) if (row.isConnected) refresh();
    });
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    mutations.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-settings-search-entry"],
    });
    mutations.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "lang"] });
    sync();
  },
});

async function installCliInstructions(api, language) {
  const entry = [...document.querySelectorAll('script[type="module"][src]')].at(-1);
  if (!entry || new URL(entry.src).protocol !== window.location.protocol) return;

  try {
    const { __webpack_require__: runtime } = await import(entry.src);
    const modules = Object.values(runtime?.c ?? {}).map(({ exports }) => exports);
    const react = modules.find((module) => module?.createElement && module?.useContext && module?.useSyncExternalStore);
    const jsx = modules.find((module) => module?.jsxs && Object.getOwnPropertyDescriptor(module, "jsx")?.writable);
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

    async function invoke(method, params) {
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
        installedClis(hostId, manager), invoke("instructions.profiles"),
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

      function checkHost() {
        if (!options || options.manager !== route()) {
          throw new Error("hostChanged");
        }
      }
      try {
        checkHost();
        const params = { cli };
        if (!reading) params.revision = file.revision;
        if (method === "save") params.text = text;
        const result = await invoke(`instructions.${method}`, params);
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
      contents: file?.text,
      hasOverride: false,
      hasError: !file && Boolean(status),
      isSaving: busy && Boolean(file),
      maxBytes: 128 * 1024,
      refetch: () => void run("read"),
      onSave: (text, callbacks) => void run("save", { text, ...callbacks }),
    } : null;
    return h(context.Provider, { value: toolbar }, h(native, { ...props, ...nativeProps, isFetching: false, key: selected }));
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
          (props.hostId === "local" || props.hostId?.startsWith("remote-ssh"))) {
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
