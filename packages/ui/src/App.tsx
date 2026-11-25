import { useEffect } from "react";
import type { VelaClient } from "@vela/client";
import { useWorkbench } from "./store/workbench.js";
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
    // 反向请求：Host 请求用户裁决权限。
    const offPermission = client.onPermissionRequest((request) => {
      useWorkbench.getState().setPermissionRequest(request);
    });

    const state = useWorkbench.getState();

    void (async () => {
      try {
        const info = await client.services.appService.info();
        state.setAppVersion(info.version);
      } catch {
        // app.info 失败不影响主流程：它只用于显示版本号。
      }

      try {
        await state.loadProviders();
        await state.loadProjects();
        state.setConnected(true);
      } catch (error) {
        state.setError(
          error instanceof Error ? error.message : "Failed to initialize workspace",
        );
      }
    })();

    return () => {
      offPermission();
      state.disposeSubscription();
    };
  }, [client]);

  return null;
}
