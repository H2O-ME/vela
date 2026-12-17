import { useCallback, useState, type Dispatch, type SetStateAction } from "react";

// 复用工具行的展开记忆，虚拟历史和重新分组按同一行身份恢复用户的选择。
const choices = new Map<string, boolean>();

export function isWorkItemOpen(key: string): boolean {
  return choices.get(key) === true;
}

export function usePersistedToolOpen(key: string, initiallyOpen = false): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [selection, setSelection] = useState(() => ({ key, open: choices.get(key) ?? initiallyOpen }));
  const open = selection.key === key ? selection.open : choices.get(key) ?? initiallyOpen;
  const update = useCallback((value: SetStateAction<boolean>) => {
    const next = typeof value === "function" ? value(choices.get(key) ?? open) : value;
    choices.delete(key);
    choices.set(key, next);
    if (choices.size > 500) choices.delete(choices.keys().next().value!);
    setSelection({ key, open: next });
  }, [key, open]);
  return [open, update];
}
