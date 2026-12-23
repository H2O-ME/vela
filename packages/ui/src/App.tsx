import { useEffect } from "react";
import type { VelaClient } from "@vela/client";
import { useWorkbench } from "./store/workbench.js";
import { describeError } from "./lib/errors.js";
import { StoreProvider } from "./store/StoreProvider.js";
import { Workbench } from "./components/Workbench.js";
import { hasApproval } from "./store/approvalInbox.js";
import { connectApprovalNotifications } from "./store/approvalNotifications.js";

/**
 * 应用根组件。
 *
 * 结构照 ZCode 的 `Root` + `StoreProvider` 分层：
 * - `App` 负责装配：注入服务、注册反向请求、拉首屏数据。
 * - `StoreProvider` 负责把 store 送到组件树。
 * - `Workbench` 及其子组件只读 store、发意图，不碰 RPC。
 *
 * 渲染期不发起请求（bootstrap 在 effect 内），
 * 因此可以安全地在 StrictMode 下重复挂载。
 */
export function App({ client }: { client: VelaClient }) {
  return (
    <StoreProvider services={client.services}>
      <AppBootstrap client={client} />
      <AppContent />
    </StoreProvider>
  );
}

/** 冷启动恢复完成前不挂载工作台：避免先闪一帧无项目/草稿页再跳到恢复的页面。 */
function AppContent() {
  const initialRestoreComplete = useWorkbench((state) => state.initialRestoreComplete);
  return initialRestoreComplete ? <Workbench /> : null;
}

function AppBootstrap({ client }: { client: VelaClient }) {
  useEffect(() => {
    const state = useWorkbench.getState();
    let active = true;
    const disconnectNotifications = connectApprovalNotifications();
    const inbox = client.services.agentService.onDynamicApprovalInbox({})(
      (snapshot) => useWorkbench.setState((current) => ({
        approvalInbox: snapshot,
        selectedApproval: current.selectedApproval && hasApproval(snapshot, current.selectedApproval) ? current.selectedApproval : null,
      })),
      (error) => useWorkbench.setState({ approvalInbox: null, errorMessage: describeError(error) }),
    );

    // 侧栏列表的实时源：新建 / 自动标题 / 阶段变化 / 归档 / 删除都由 Host 推送，
    // 不再依赖"下一次 loadSessions"才刷新（ZCode 的任务列表同样是推送态）。
    const sessionChanges =
      client.services.sessionService.onDynamicSessionChanged({})((change) =>
        useWorkbench.getState().applySessionChange(change),
      );
    // 项目 / Provider 同款双通道（ZCode onDidChange + mutation 返回值）：
    // 设置页保存后无需整表重拉，事件按 id 原位替换。
    const projectChanges =
      client.services.projectService.onDynamicProjectChanged({})((change) =>
        useWorkbench.getState().applyProjectChange(change),
      );
    const providerChanges =
      client.services.providerService.onDynamicProviderChanged({})((change) =>
        useWorkbench.getState().applyProviderChange(change),
      );

    // 断线感知（ZCode `conversationProjectionStore` 的断线出口）：Host 进程
    // 死亡或传输断开时亮徽标并把活跃会话换到断线面板，而不是静默死掉。
    const peerClosed = client.onDidClose(() =>
      useWorkbench.getState().peerDisconnected(),
    );

    void (async () => {
      // MessagePort 已建立，Host 连接本身是好的；数据加载失败不应让 header
      // 永远停在「连接中」。错误交给 banner 呈现，而不是伪装成还在连接。
      state.setConnected(true);

      try {
        try {
          await state.loadAppInfo();
        } catch {
          // app.info 失败不影响主流程：设置页「常规」会显示占位数据。
        }

        if (!active) return;
        void state.loadProviders().catch((error) => {
          if (active) state.setError(describeError(error));
        });
        try {
          await state.loadProjects();
          if (active) await state.restoreInitialSelection();
        } catch (error) {
          if (active) state.setError(describeError(error));
        }
      } finally {
        // 只有本次启动流程仍有效才放行工作台；StrictMode 清理后的旧流程不能提前放行。
        if (active) useWorkbench.setState({ initialRestoreComplete: true });
      }
    })();

    return () => {
      active = false;
      peerClosed.dispose();
      inbox.dispose();
      disconnectNotifications();
      useWorkbench.setState({ approvalInbox: null, selectedApproval: null, directoryStatus: "loading", initialRestoreComplete: false, displayedApproval: null });
      sessionChanges.dispose();
      projectChanges.dispose();
      providerChanges.dispose();
      state.disposeSubscription();
    };
  }, [client]);

  return null;
}
