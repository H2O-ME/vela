import { useCallback, useEffect, useRef, useState } from "react";
import { useVelaStore } from "../store/StoreProvider.js";

/**
 * 工作区主视图切换（ZCode `workspaceMainView` 的 Vela 等价物）。
 *
 * ZCode 的主区是 chat/automations/plugin-store 三视图互斥，插件市场只替换
 * 中间对话列、侧栏与右侧面板保持（参考图）；Vela 目前只有 chat 与
 * plugin-store 两视图。状态住 Workbench（跨面板），侧栏按钮只发命令、
 * 不持有第二份 open 状态（旧弹窗的本地 state 已删除）。
 *
 * 主视图切换即时生效、不做 presence 延迟卸载（usePresence 的注释明确
 * 「常驻页面不要用」）；再次点侧栏「插件市场」回到 chat（toggle）。
 *
 * 任何任务导航（点任务行 / 新建任务 / 切项目 / 打开审批卡 / 命令中心定位）
 * 都必须先离开市场页——照 ZCode Shell 的 `showChatMainView()` 收口：
 * 这些动作最终都走 store 的 selectSession/startNewTask/selectProject，
 * 它们在意图成立时递增 `chatFocusRequestVersion`（store 只广播信号，
 * 主视图状态仍归本钩子），本钩子监听到 version 变化就切回 chat。
 * 版本号必须是单调递增的 signal 而非布尔：市场页打开着重复点同一任务
 * 也要能触发，布尔信号会被「已经是 chat」短路掉。
 */
export type WorkspaceMainView = "chat" | "plugin-store";

export function useWorkspaceMainView(): {
  mainView: WorkspaceMainView;
  pluginStoreOpen: boolean;
  openPluginStore(): void;
  togglePluginStore(): void;
  closePluginStore(): void;
} {
  const [mainView, setMainView] = useState<WorkspaceMainView>("chat");
  const pluginStoreOpen = mainView === "plugin-store";
  const chatFocusRequestVersion = useVelaStore(
    (state) => state.chatFocusRequestVersion,
  );
  const seenChatFocusVersion = useRef(chatFocusRequestVersion);

  const openPluginStore = useCallback(() => setMainView("plugin-store"), []);
  const togglePluginStore = useCallback(() => {
    setMainView((current) => (current === "plugin-store" ? "chat" : "plugin-store"));
  }, []);
  const closePluginStore = useCallback(() => setMainView("chat"), []);

  useEffect(() => {
    if (chatFocusRequestVersion === seenChatFocusVersion.current) return;
    seenChatFocusVersion.current = chatFocusRequestVersion;
    setMainView("chat");
  }, [chatFocusRequestVersion]);

  return {
    mainView,
    pluginStoreOpen,
    openPluginStore,
    togglePluginStore,
    closePluginStore,
  };
}
