# Island for Codex

Island 是一个 CodexHost 桌面端外观扩展。它把侧栏、对话区和输入框分成圆角悬浮面板，用底色和间距划分区域。

![Island 封面，展示深色与浅色界面](assets/island-cover.png)

![Island 深色模式示例](assets/island-dark.png)
![Island 浅色模式示例](assets/island-light.png)

## 安装和使用

1. 在 CodexHost 插件中心搜索 **Island**，或从 GitHub Releases 下载 ZIP 后本地导入。
2. 打开 Codex 的「设置 → 外观 → 主题 → 自定义主题」，选择「island 毛玻璃」。
3. 在同一页自定义窗口底色、左侧会话栏、中间对话区和右侧面板。每项都可以单独恢复默认。
4. 鼠标靠近聊天内容的左边或右边时，会出现一小段拖动线。拖动可以调整对话宽度，双击恢复默认。

Island 适配浅色和深色模式，并分别保存两套配色。对话宽度也会保存。界面提供中文和英文，随 Codex 的语言设置切换。

## 自定义指令

在「设置 → 个性化」里，从「Codex 记忆」旁的下拉菜单选择本机或已连接的 SSH 主机。再打开「自定义指令」下的 `AGENTS.md`，用工具栏的「指令文件」下拉框选择已安装且受支持的 CLI。点「同步」可把 Codex 的全局指令写入该 CLI 的全局指令文件。以后再次同步只更新同步段，保留文件里的其他内容。

## English

Island is an appearance extension for Codex Desktop running through CodexHost. It gives the sidebar, chat area, and composer their own rounded surfaces, with a compact layout in light and dark mode.

Search for **Island** in the CodexHost extension center, or import the ZIP from GitHub Releases. In Codex, open **Settings → Appearance → Theme → Custom themes** and choose **Island Frosted Glass**. Set and reset the window, conversation list, chat area, and right-panel colors individually. Hover near either edge of the conversation and drag to resize, or double-click to reset.

In **Settings → Personalization**, use the menu next to **Codex memory** to choose your computer or a connected SSH host. Open **AGENTS.md** under **Custom instructions**, then choose an installed, supported CLI to edit its instruction file. **Sync** copies the global Codex `AGENTS.md` into a marked block inside that file. Later syncs update the marked block and preserve the surrounding text.
