import { useEffect } from "react";
import type { VelaClient } from "@vela/client";
import { useWorkbench } from "./store/workbench.js";
import { describeError } from "./lib/errors.js";
import { StoreProvider } from "./store/StoreProvider.js";
import { Workbench } from "./components/Workbench.js";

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
      <Workbench />
    </StoreProvider>
  );
}

function AppBootstrap({ client }: { client: VelaClient }) {
  useEffect(() => {
    // 权限提示不在这里接线：它是会话状态（`pendingInteractions`），
    // 随快照与 state.updated 到达 store。
    const state = useWorkbench.getState();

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
    // workflow 进度（expert 线）：事件流是唯一增量通道，胶囊的投影在这里进 store；
    // 权威快照仍在 Host（ZCode onWorkflowEvent 同职责）。
    const workflowEvents =
      client.services.workflowService.onDynamicWorkflowEvent()((event) =>
        useWorkbench.getState().applyWorkflowEvent(event),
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
        await state.loadAppInfo();
      } catch {
        // app.info 失败不影响主流程：设置页「常规」会显示占位数据。
      }

      try {
        await state.loadProviders();
        await state.loadProjects();
      } catch (error) {
        state.setError(describeError(error));
      }
    })();

    return () => {
      peerClosed.dispose();
      sessionChanges.dispose();
      projectChanges.dispose();
      providerChanges.dispose();
      workflowEvents.dispose();
      state.disposeSubscription();
    };
  }, [client]);

  return null;
}
