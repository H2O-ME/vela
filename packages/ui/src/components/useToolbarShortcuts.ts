import { useEffect, useState } from "react";
import type { ModelSelection } from "@vela/shared";
import { useVelaStore } from "../store/StoreProvider.js";
import { shouldIgnoreEscapeForStopGeneration } from "../lib/escapeStop.js";
import {
  getChatToolbarShortcutKey,
  getNextConfigSelectValue,
} from "../lib/toolbarShortcuts.js";
import { resolveModelThoughtOption } from "../lib/modelThoughtOption.js";
import { pickDefaultModel } from "../lib/providerSelection.js";

/**
 * composer 工具栏快捷键（照 ZCode `V4ComposerToolbar` 的 Ctrl/Cmd+M 模型、
 * Ctrl/Cmd+Shift+M 循环权限模式、Ctrl/Cmd+T 循环思考档位）。
 *
 * 与档位控件同源：档位循环取 `resolveModelThoughtOption` 的声明顺序，
 * 写入复用完整选模命令（含 options.reasoningLevel），不单独改一个字段——
 * ZCode `handleSelectThought` 也是复用 `handleSelectModel`，ACK 成功才确认草稿。
 */
const MODE_ORDER = ["build", "guarded", "yolo"] as const;

export function useToolbarShortcuts(enabled: boolean): {
  modelMenuOpen: boolean;
  setModelMenuOpen(open: boolean): void;
} {
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const providers = useVelaStore((state) => state.providers);
  const session = useVelaStore(
    (state) =>
      state.sessions.find((entry) => entry.id === state.activeSessionId) ?? null,
  );
  const sessionMode = useVelaStore(
    (state) =>
      state.sessions.find((entry) => entry.id === state.activeSessionId)
        ?.permissionMode,
  );
  const draftMode = useVelaStore((state) => state.draftPermissionMode);
  const draftModel = useVelaStore((state) => state.draftModel);
  const patchActiveSession = useVelaStore((state) => state.patchActiveSession);
  const setDraftModel = useVelaStore((state) => state.setDraftModel);
  const setDraftPermissionMode = useVelaStore(
    (state) => state.setDraftPermissionMode,
  );

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      // 菜单/弹窗/输入法合成态内不抢快捷键（与 Esc 停止同一浮层判定）。
      if (event.isComposing || shouldIgnoreEscapeForStopGeneration(event)) return;
      const shortcut = getChatToolbarShortcutKey(event);
      if (!shortcut) return;
      event.preventDefault();

      if (shortcut === "model") {
        setModelMenuOpen((open) => !open);
        return;
      }
      if (shortcut === "mode") {
        const current = session ? sessionMode : draftMode;
        const next = getNextConfigSelectValue(MODE_ORDER, current ?? undefined);
        if (!next) return;
        if (session) void patchActiveSession({ permissionMode: next });
        else setDraftPermissionMode(next);
        return;
      }

      // thought：按目录声明顺序循环，写入当前选模的完整对象。
      const selection: ModelSelection | null =
        session ? session.model : pickDefaultModel(providers, draftModel);
      if (!selection) return;
      const option = resolveModelThoughtOption({
        providers,
        providerId: selection.providerId,
        modelId: selection.modelId,
        currentValue: selection.options?.reasoningLevel,
      });
      if (!option) return;
      // 照 ZCode `getNextThoughtLevelValue`：单档位/无档位不循环。
      if (option.options.length < 2) return;
      const next = getNextConfigSelectValue(
        option.options.map((entry) => entry.value),
        option.currentValue || undefined,
      );
      if (!next) return;
      const nextSelection: ModelSelection = {
        providerId: selection.providerId,
        modelId: selection.modelId,
        options: { ...selection.options, reasoningLevel: next },
      };
      if (session) void patchActiveSession({ model: nextSelection });
      else setDraftModel(nextSelection);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    enabled,
    providers,
    session,
    sessionMode,
    draftMode,
    draftModel,
    patchActiveSession,
    setDraftModel,
    setDraftPermissionMode,
  ]);

  return { modelMenuOpen, setModelMenuOpen };
}
