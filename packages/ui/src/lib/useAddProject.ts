import { useCallback, useState } from "react";
import { useVelaStore } from "../store/StoreProvider.js";

/**
 * 「添加项目」的唯一入口：打开目录选择器 → `addProject`。
 *
 * 侧栏空态与工作台「未选择项目」空态共用，避免两处各自维护 adding 状态。
 * 取消选择直接返回，不写入任何状态。
 */
export function useAddProject(): { adding: boolean; addProject(): Promise<void> } {
  const add = useVelaStore((state) => state.addProject);
  const [adding, setAdding] = useState(false);

  const addProject = useCallback(async () => {
    const rootPath = await window.vela?.pickDirectory();
    if (!rootPath) return;
    setAdding(true);
    try {
      await add(rootPath);
    } finally {
      setAdding(false);
    }
  }, [add]);

  return { adding, addProject };
}
